import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, ScrollView, View, type ViewStyle } from "react-native";
import {
  useAgents,
  useHosts,
  useProjects,
  useTranslation,
  useWorkspaces,
  type AgentRef,
  type PluginSidebarViewProps,
} from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { checkoutKey, worktreeKey } from "../shared/project-rpc";
import {
  branchesBelow,
  buildTree,
  checkoutLanes,
  hoistLevelPins,
  noProjectHostId,
  workspaceProjectKey,
  worktreeProjectAliases,
  type Lane,
  type ProjectRoot,
  type ProjectTree,
  type TreeNode,
} from "../shared/tree";
import { computeGeometry } from "../shared/sidebar-settings";
import { type ActivePath, computeActivePath, latestActivityDay, parseTimestampMs, sortTreeNodesByMode } from "../shared/sidebar-logic";
import {
  PROJECT_INDICATOR_SEP,
  computeDescendantSummaries,
  computeProjectIndex,
  computeProjectPendingPermissions,
  computeProjectUrgency,
  computeWorkspaceRowStatus,
  mergeProjectUrgency,
  sameDescendantSummary,
  sameWorkspaceRowStatus,
  type AgentStatusEntry,
  type NodeDescendantSummary,
  type WorkspaceRowStatus,
} from "../shared/sidebar-perf";
import { palette, worktreeBadge } from "./look";
import { agentBucket, isAgentTurnActive } from "./marks";
import { useMarkRead } from "./mark-read";
import type { Bucket } from "./look";
import { GeneralPlaceholder, useChatDir } from "./chat";
import { useRetitleAvailable } from "./retitle";
import { HiddenProjects } from "./hide-project";
import { ReorderBar, useProjectOrder } from "./project-order";
import {
  applyOrder,
  dropIndex,
  move,
  nodesFor,
  orderTree,
  placeAt,
  projectOrderKey,
  rootsGroup,
  sectionByHost,
  upgradeOrder,
  type BlockLayout,
} from "../shared/project-order";
import { usePendingPermissions } from "./pending-permissions";
import { useProviderSubagents } from "./running-items";
import { useKeyedStore, useSharedStore, useValueStore } from "./keyed-store";
import { ContextMenuHost, type ContextMenuItem, type ContextMenuState } from "./sidebar/context-menu";
import {
  BatchActionBar,
  BatchArchiveModal,
  BatchBroadcastModal,
  useBatchController,
  type SelectedRowDescriptor,
} from "./sidebar/batch-actions";
import { extText } from "./sidebar/ext-strings";
import { PinnedSection } from "./sidebar/pinned-section";
import { useSidebarIndex } from "./sidebar/use-sidebar-index";
import { useSidebarCollapse, useSidebarSettingsValues } from "./sidebar/use-sidebar-prefs";
import {
  EMPTY_SELECTION,
  applyRowSelectionClick,
  flattenVisibleRowKeys,
  pruneSelection,
  shouldCommitSelectionState,
  toggleRowSelection,
  type SelectionModifiers,
  type SelectionState,
} from "../shared/sidebar-selection";
import { useOwnHost } from "./own-host";
import { TerminalIndexWatcher, sameTerminals, type TerminalIndex } from "./terminal-index";
import { useWorktrees } from "./worktrees";
import {
  displayedOrder,
  hiddenKeySet,
  isHiddenProject,
  reorderSection,
  sectionSaved,
  unsavedLast,
  visibleProjectBlocks,
} from "./sidebar-visibility";
import {
  ROOT,
  FLASH_MS,
  NEVER,
  DAY_MS,
  EMPTY_KEYS,
  projectsGroup,
  isProjectsGroup,
  type DragTarget,
  type Drag,
  type DropMark,
  type DragState,
  DragStateContext,
  type BranchBelow,
  type Ctx,
  TrailContext,
  EMPTY_LAST_TRAIL,
  IDLE_CONTINUES,
} from "./tree/context";
import { sidebarText } from "./sidebar-strings";
import { Node, PinnedTreeRow } from "./tree/node";
import { FoldGroupRow, HostHeader, ProjectBlock } from "./tree/project";

/** Group keys → member keys, plus a key → ref lookup. */
function index<Ref extends { key: string }>(
  groups: readonly { key: string; items: readonly Ref[] }[],
) {
  const owner = new Map<string, string | null>();
  const refs = new Map<string, Ref>();
  for (const group of groups) {
    for (const ref of group.items) {
      owner.set(ref.key, group.key === ROOT ? null : group.key);
      refs.set(ref.key, ref);
    }
  }
  return { owner, refs };
}

const visibleWorkspace = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt;

// "closed" only means the agent's process is down (after a daemon restart, for instance); the
// session is still there and Paseo's own sidebar keeps it. Archived agents never reach here.
const visibleAgent = (a: PluginAgentSnapshot) => !a.background;

/** No rails above a flat view's rows: every row there is a top-level one. */
const NO_TRAIL: readonly boolean[] = [];
/** A flat list draws every project's rows, so folding is not in effect there. */
const ALWAYS_OPEN = () => true;
/** No level pins in a flat list. */
const NO_LEVEL_PINS: ReadonlyMap<string, number> = new Map();
/** The pinned section draws no checkout runs. */
const NO_LANES: Ctx["lane"] = { get: () => undefined, subscribe: () => () => {} };
/** The flat list's own Inactive group: a flat list has no project to fold its quiet rows into. */
const FLAT_INACTIVE_KEY = "inactive:flat";

export function NestedSidebar(view: PluginSidebarViewProps) {
  // The free chat folder is a project like the others, drawn as "General" (see `isChatProject`).
  const { settings } = useSidebarSettingsValues();
  const chatDir = useChatDir(settings.showGeneral);
  const pendingPermissions = usePendingPermissions();
  const hasPendingPermission = useCallback(
    (ref: AgentRef) => pendingPermissions.get(ref.hostId)?.has(ref.id) ?? false,
    [pendingPermissions],
  );
  const inTree = visibleWorkspace;
  // Agents only reach the tree through their workspace, so filtering workspaces is enough.
  // Ordered lists, then the same entities grouped by each relation the tree needs.
  const workspaceOrder = useWorkspaces({ where: inTree, orderBy: ["createdAt", "desc"] });
  const agentOrder = useAgents({ where: visibleAgent, orderBy: ["createdAt", "asc"] });
  const byProject = useWorkspaces({ where: inTree, groupBy: workspaceProjectKey });
  const byCreator = useWorkspaces({
    where: inTree,
    groupBy: (w) => w.parentAgent?.key ?? ROOT,
  });
  const byWorkspace = useAgents({ where: visibleAgent, groupBy: (a) => a.workspace.key });
  const byParent = useAgents({ where: visibleAgent, groupBy: (a) => a.parentAgent?.key ?? ROOT });
  // Every project, empty ones included: a project whose sessions are all archived keeps its block.
  const projects = useProjects({ orderBy: ["displayName", "asc"] });

  const byRoot = useProjects({ groupBy: (pr) => pr.rootPath });
  const ownHost = useOwnHost();
  const agentsByCwd = useAgents({ where: visibleAgent, groupBy: (a) => a.cwd });
  const workspacesByDir = useWorkspaces({ where: inTree, groupBy: (w) => w.directory });
  const ownHostCwds = useMemo(() => {
    if (ownHost === null) return [];
    const set = new Set<string>();
    for (const group of agentsByCwd) {
      if (group.key.length > 0 && group.items.some((r) => r.hostId === ownHost)) set.add(group.key);
    }
    for (const group of workspacesByDir) {
      if (group.key.length > 0 && group.items.some((r) => r.hostId === ownHost)) set.add(group.key);
    }
    // Project roots too: a project opened on a linked worktree folder is drawn in its main project.
    for (const group of byRoot) {
      if (group.key.length > 0 && group.items.some((r) => r.hostId === ownHost)) set.add(group.key);
    }
    return [...set].sort();
  }, [ownHost, agentsByCwd, workspacesByDir, byRoot]);
  const worktrees = useWorktrees({ cwds: ownHostCwds });
  // Projects opened on a linked worktree folder, drawn inside their main checkout's project.
  const projectAlias = useMemo(() => {
    const roots: ProjectRoot[] = [];
    for (const group of byRoot) for (const ref of group.items) roots.push({ key: ref.key, hostId: ref.hostId, rootPath: group.key });
    return worktreeProjectAliases(roots, (hostId, rootPath) => worktrees.get(worktreeKey(hostId, rootPath))?.mainWorktreePath ?? null);
  }, [byRoot, worktrees]);

  const { tree, workspaceRefs, agentRefs, agentWorkspace, workspaceProject } = useMemo(() => {
    const project = index(byProject);
    const creator = index(byCreator);
    const workspace = index(byWorkspace);
    const parent = index(byParent);
    const agentWorkspace = new Map<string, string>();
    for (const [agent, ws] of workspace.owner) if (ws) agentWorkspace.set(agent, ws);
    const workspaceProject = new Map<string, string>();
    for (const [ws, pr] of project.owner) if (pr) workspaceProject.set(ws, projectAlias.get(pr) ?? pr);
    return {
      tree: buildTree({
        workspaces: workspaceOrder.map((r) => r.key),
        agents: agentOrder.map((r) => r.key),
        workspaceProject,
        workspaceParentAgent: creator.owner,
        agentWorkspace,
        agentParent: parent.owner,
      }),
      workspaceRefs: project.refs,
      agentRefs: workspace.refs,
      agentWorkspace,
      workspaceProject,
    };
  }, [workspaceOrder, agentOrder, byProject, byCreator, byWorkspace, byParent, projectAlias]);

  const g = useMemo(() => computeGeometry(settings), [settings]);

  // Top-level aggregated status queries replace 7-9 per-row/per-project collection subscriptions.
  const agentsByStatus = useAgents({
    where: visibleAgent,
    groupBy: (a) => {
      const pendingPerm = hasPendingPermission(a.ref);
      return `${agentBucket(a, pendingPerm)}|${isAgentTurnActive(a.status) ? "1" : "0"}|${pendingPerm ? "1" : "0"}`;
    },
  });
  const { descendantSummary, projectPendingPermissions, agentStatus } = useMemo(() => {
    const statusMap = new Map<string, AgentStatusEntry>();
    for (const group of agentsByStatus) {
      const [bucket = "done", activeFlag = "0", permFlag = "0"] = String(group.key).split("|");
      const entry: AgentStatusEntry = {
        bucket: bucket as Bucket,
        activeTurn: activeFlag === "1",
        pendingPermission: permFlag === "1",
      };
      for (const ref of group.items) statusMap.set(ref.key, entry);
    }
    const summary = computeDescendantSummaries(tree, statusMap);
    const pendingProjects = computeProjectPendingPermissions(tree, summary, statusMap);
    return { descendantSummary: summary, projectPendingPermissions: pendingProjects, agentStatus: statusMap };
  }, [tree, agentsByStatus]);
  // Unchanged values keep their object so only the rows whose numbers moved re-render.
  const summaryStore = useSharedStore<NodeDescendantSummary>(descendantSummary, sameDescendantSummary);
  const workspaceRowStatus = useMemo(() => computeWorkspaceRowStatus(tree, agentStatus), [tree, agentStatus]);
  const rowStatusStore = useSharedStore<WorkspaceRowStatus>(workspaceRowStatus, sameWorkspaceRowStatus);
  const pendingMap = useMemo(
    () => new Map([...projectPendingPermissions].map((key) => [key, true] as const)),
    [projectPendingPermissions],
  );
  const pendingStore = useKeyedStore<boolean>(pendingMap);
  const busyMap = useMemo(
    () => new Map([...agentStatus].filter(([, s]) => s.activeTurn || s.bucket !== "done").map(([key]) => [key, true] as const)),
    [agentStatus],
  );
  const busyAgents = useKeyedStore<true>(busyMap);

  const workspacesByProjectIndicator = useWorkspaces({
    where: inTree,
    groupBy: (w) => `${workspaceProjectKey(w)}${PROJECT_INDICATOR_SEP}${w.indicator}`,
  });
  const projectUrgent = useMemo(
    () =>
      mergeProjectUrgency(
        computeProjectUrgency(
          workspacesByProjectIndicator.map((group) => {
            const sep = group.key.lastIndexOf(PROJECT_INDICATOR_SEP);
            const alias = sep > 0 ? projectAlias.get(group.key.slice(0, sep)) : undefined;
            return alias ? { ...group, key: alias + group.key.slice(sep) } : group;
          }),
        ),
        tree,
        agentStatus,
        descendantSummary,
      ),
    [workspacesByProjectIndicator, projectAlias, tree, agentStatus, descendantSummary],
  );
  const urgentStore = useKeyedStore<Bucket>(projectUrgent);

  // Terminals and scripts are not rows: the row that carries their workspace counts them. Only
  // workspaces in the tree count; the watcher re-renders the sidebar only when a chip would change.
  const [workspaceTerminals, setWorkspaceTerminals] = useState<TerminalIndex>(() => new Map());
  const terminalStore = useSharedStore(workspaceTerminals, sameTerminals);
  // The agent each workspace row stands for: pinned rows open it rather than the workspace.
  const rowAgentByWorkspace = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (nodes: readonly TreeNode[]) => {
      for (const n of nodes) {
        if (n.kind === "workspace" && n.agentKey) map.set(n.key, n.agentKey);
        walk(n.children);
      }
    };
    for (const block of tree) walk(block.roots);
    return map;
  }, [tree]);
  const resolveRootAgent = useCallback(
    (workspaceKey: string): AgentRef | null => {
      const key = rowAgentByWorkspace.get(workspaceKey);
      return key ? (agentRefs.get(key) ?? null) : null;
    },
    [rowAgentByWorkspace, agentRefs],
  );

  // One top-level query replaces a per-Node `useAgent(ref, a => a.backgroundWork.count)` subscription.
  const hasBackgroundWork = useCallback(
    (a: PluginAgentSnapshot) => visibleAgent(a) && a.backgroundWork.count > 0,
    [],
  );
  const bgWorkAgents = useAgents({
    where: settings.showRunningItems ? hasBackgroundWork : NEVER,
  });
  // Only on hosts that are online, so a row subscribes again when its host comes back.
  const hosts = useHosts();
  const backgroundWork = useKeyedStore<true>(
    useMemo(() => {
      const online = new Set(hosts.filter((h) => h.status === "online").map((h) => h.serverId));
      return new Map(bgWorkAgents.filter((r) => online.has(r.hostId)).map((r) => [r.key, true] as const));
    }, [bgWorkAgents, hosts]),
  );

  const retitleAvailable = useRetitleAvailable();
  const rowWorktrees = useMemo(() => {
    const map = new Map<string, string>();
    const add = (groups: readonly { key: string; items: readonly { key: string; hostId: string }[] }[]) => {
      for (const group of groups) {
        for (const ref of group.items) {
          const info = worktrees.get(worktreeKey(ref.hostId, group.key));
          if (info && worktreeBadge(info)) map.set(ref.key, checkoutKey(ref.hostId, info));
        }
      }
    };
    add(agentsByCwd);
    add(workspacesByDir);
    return map;
  }, [agentsByCwd, workspacesByDir, worktrees]);
  const rowWorktree = useCallback((nodeKey: string) => rowWorktrees.get(nodeKey) ?? null, [rowWorktrees]);
  // Every row's branch, badge or not (the main checkout on its default branch counts too), for the
  // nested-branch summary. Keyed like the badge's checkout, so one worktree and branch is one entry.
  const rowBranches = useMemo(() => {
    const map = new Map<string, { key: string; label: string; worktreePath: string | null }>();
    const add = (groups: readonly { key: string; items: readonly { key: string; hostId: string }[] }[]) => {
      for (const group of groups) {
        for (const ref of group.items) {
          const info = worktrees.get(worktreeKey(ref.hostId, group.key));
          if (!info) continue;
          const label = info.detached ? (info.head ?? "HEAD") : (info.branch ?? info.head ?? "HEAD");
          map.set(ref.key, { key: checkoutKey(ref.hostId, info), label, worktreePath: info.isMain ? null : info.worktreePath });
        }
      }
    };
    add(agentsByCwd);
    add(workspacesByDir);
    return map;
  }, [agentsByCwd, workspacesByDir, worktrees]);
  const projectRefs = useMemo(() => new Map(projects.map((r) => [r.key, r])), [projects]);
  // The saved order names projects by host and root folder, which outlive the project's id; the
  // same folder on two hosts is two projects with places of their own.
  const projectRoot = useMemo(() => {
    const map = new Map<string, { orderKey: string; root: string }>();
    for (const group of byRoot) {
      for (const ref of group.items) map.set(ref.key, { orderKey: projectOrderKey(ref.hostId, group.key), root: group.key });
    }
    return map;
  }, [byRoot]);
  const order = useProjectOrder();
  const rootOf = useCallback(
    (key: string) => {
      const host = noProjectHostId(key);
      return host !== null ? projectOrderKey(host, "") : (projectRoot.get(key)?.orderKey ?? key);
    },
    [projectRoot],
  );
  // The chat folder's project, on any host: drawn as "General", last until it is given a place.
  const isChatProject = useCallback(
    (key: string) => chatDir !== null && projectRoot.get(key)?.root === chatDir,
    [chatDir, projectRoot],
  );
  // Agents by the day of their last activity, for the "Inactive" groups: a coarse key, so streaming
  // does not re-render. Only General's agents unless the setting covers every project.
  const olderScope = settings.olderSessions;
  const whereDated = useCallback(
    (a: PluginAgentSnapshot) => visibleAgent(a) && (olderScope === "all" || (chatDir !== null && a.cwd === chatDir)),
    [olderScope, chatDir],
  );
  const agentDays = useAgents({
    where: olderScope === "off" ? NEVER : whereDated,
    groupBy: (a) => String(Math.floor(parseTimestampMs(a.lastActivityAt || a.createdAt) / DAY_MS)),
  });
  const agentDay = useMemo(() => {
    const map = new Map<string, number>();
    for (const group of agentDays) for (const ref of group.items) map.set(ref.key, Number(group.key));
    return map;
  }, [agentDays]);
  // An empty workspace has no agent to date it: its own last prompt, else its creation, decides
  // whether it is quiet. A host that reports neither is left out, so no row is folded on a guess.
  const whereDatedWorkspace = useCallback(
    (w: PluginWorkspaceSnapshot) =>
      visibleWorkspace(w) &&
      (w.lastPromptAt !== null || w.createdAt !== null) &&
      (olderScope === "all" || (chatDir !== null && w.directory === chatDir)),
    [olderScope, chatDir],
  );
  const workspaceDays = useWorkspaces({
    where: olderScope === "off" ? NEVER : whereDatedWorkspace,
    groupBy: (w) => String(Math.floor(parseTimestampMs(w.lastPromptAt ?? w.createdAt ?? "") / DAY_MS)),
  });
  const workspaceDay = useMemo(() => {
    const map = new Map<string, number>();
    for (const group of workspaceDays) for (const ref of group.items) map.set(ref.key, Number(group.key));
    return map;
  }, [workspaceDays]);
  // An order saved before hosts were told apart names root folders: each such entry stands for
  // that folder's projects on every host until the order is saved again.
  const savedOrder = useMemo(
    () => upgradeOrder(order.saved, [...projectRoot.values()].map((v) => ({ key: v.orderKey, root: v.root }))),
    [order.saved, projectRoot],
  );
  const rootGroup = useCallback((projectKey: string) => rootsGroup(rootOf(projectKey)), [rootOf]);
  const nodeOrders = useCallback(
    (projectKey: string) =>
      nodesFor(order.nodes, rootGroup(projectKey), rootsGroup(projectRoot.get(projectKey)?.root ?? projectKey)),
    [order.nodes, rootGroup, projectRoot],
  );

  const collapse = useSidebarCollapse(settings.defaultCollapseSubagents);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  // A flat list is ordered by `sortMode`, never by a drag: the drop target is measured inside the row's
  // own project group, so a drop there would land somewhere else on screen and still save an order the
  // flat view ignores. Only project grouping drags sessions.
  const canDragSessions = settings.sortMode === "manual" && settings.projectGrouping === "project";
  const canDragSessionsRef = useRef(canDragSessions);
  canDragSessionsRef.current = canDragSessions;

  // With one host every project is on it, so it goes unsaid. With more, host section headers
  // are shown only when enabled; menus and remove dialogs still name the host to disambiguate.
  const multiHost = hosts.length > 1;
  const hostSections = multiHost && settings.showHostHeaders;
  const hostLabel = useCallback(
    (hostId: string) => (multiHost ? (hosts.find((h) => h.serverId === hostId)?.label || hostId) : null),
    [hosts, multiHost],
  );
  const hostOf = useCallback(
    (projectKey: string) => (hostSections ? (projectRefs.get(projectKey)?.hostId ?? noProjectHostId(projectKey)) : null),
    [hostSections, projectRefs],
  );
  const hiddenKeys = useMemo(() => hiddenKeySet(order.hidden), [order.hidden]);
  // Order keys of hidden projects: their place in the saved order survives reordering the rest.
  const hiddenRoots = useMemo(
    () => new Set(projects.filter((r) => isHiddenProject(r, hiddenKeys)).map((r) => rootOf(r.key))),
    [projects, hiddenKeys, rootOf],
  );

  const nodeMeta = useSidebarIndex({
    inTree,
    visibleAgent,
    sortMode: settings.sortMode,
  });

  // Projects with sessions in tree order (most recent work first), then empty ones by name.
  const allBlocks = useMemo(() => {
    const all: ProjectTree[] = [...tree];
    const inTreeSet = new Set(tree.map((b) => b.projectKey));
    for (const ref of projects) {
      if (!inTreeSet.has(ref.key) && !projectAlias.has(ref.key)) all.push({ projectKey: ref.key, roots: [] });
    }
    return all;
  }, [tree, projects, projectAlias]);
  // What a reorder starts from: every project where the sidebar puts it now, hidden ones included,
  // so a hidden project keeps its place even when the saved order has never named it.
  const chatOrderKeys = useMemo(
    () => new Set(allBlocks.filter((b) => isChatProject(b.projectKey)).map((b) => rootOf(b.projectKey))),
    [allBlocks, isChatProject, rootOf],
  );
  const baseOrder = useMemo(
    () => unsavedLast(displayedOrder(allBlocks.map((b) => rootOf(b.projectKey)), savedOrder), (k) => k, chatOrderKeys, savedOrder),
    [allBlocks, savedOrder, rootOf, chatOrderKeys],
  );
  // Rows pinned within their level go first among their siblings (pin order, or the manual order).
  // A flat list has no level to pin within, so pins saved for a level are ignored there rather than
  // silently hoisting rows nobody can unpin from the row itself.
  const levelPinOrder = useMemo(
    () =>
      settings.projectGrouping === "flat"
        ? NO_LEVEL_PINS
        : new Map(collapse.state.levelPins.map((key, i) => [key, i] as const)),
    [collapse.state.levelPins, settings.projectGrouping],
  );
  const isLevelPinned = useCallback((key: string) => levelPinOrder.has(key), [levelPinOrder]);
  const topPinSet = useMemo(() => new Set(collapse.state.topPins), [collapse.state.topPins]);
  const isTopPinned = useCallback((key: string) => topPinSet.has(key), [topPinSet]);
  const fullBlocks = useMemo(() => {
    // Hidden from this sidebar (project.hide): by host and id, since ids can repeat across hosts.
    // With General turned off its folder's project is left out, like a hidden project.
    const shown = visibleProjectBlocks(allBlocks, projectRefs, hiddenKeys).filter((b) => settings.showGeneral || !isChatProject(b.projectKey));
    // Projects follow saved manual order, new ones after it; sessions inside each project follow `settings.sortMode`.
    const ordered = unsavedLast(applyOrder(shown, savedOrder, (b) => rootOf(b.projectKey), "last"), (b) => rootOf(b.projectKey), chatOrderKeys, savedOrder).map((b) => ({
      ...b,
      roots:
        settings.sortMode === "manual"
          ? orderTree(b.roots, rootGroup(b.projectKey), nodeOrders(b.projectKey))
          : sortTreeNodesByMode(b.roots, settings.sortMode, nodeMeta),
    })).map((b) => ({ ...b, roots: hoistLevelPins(b.roots, levelPinOrder, settings.sortMode === "manual") }));
    if (!hostSections) return ordered;
    // Hosts in the app's order, a host it no longer lists last; projects keep their order inside.
    return sectionByHost(ordered, (b) => hostOf(b.projectKey), hosts.map((h) => h.serverId));
  }, [allBlocks, projectRefs, hiddenKeys, savedOrder, rootOf, rootGroup, nodeOrders, hostSections, hosts, hostOf, settings.sortMode, nodeMeta, levelPinOrder, chatOrderKeys, settings.showGeneral, isChatProject]);

  // A project's top row pinned to the pinned section is drawn only there (with its nested rows);
  // nested rows stay under their parent, where the lineage is. `fullBlocks` keeps every row for the
  // pinned section, branch summaries, selection and the active path.
  const isPinnedWorkspace = useCallback((w: PluginWorkspaceSnapshot) => inTree(w) && w.pinnedAt !== null, [inTree]);
  const pinnedWorkspaces = useWorkspaces({ where: settings.showPinnedSection && settings.pinnedLeaveProject ? isPinnedWorkspace : NEVER });
  const blocks = useMemo(() => {
    const agents = settings.showPinnedSection && settings.pinnedLeaveProject ? topPinSet : EMPTY_KEYS;
    if (agents.size === 0 && pinnedWorkspaces.length === 0) return fullBlocks;
    const workspaces = new Set(pinnedWorkspaces.map((r) => r.key));
    const moved = (node: TreeNode) =>
      node.kind === "workspace" ? workspaces.has(node.key) || (node.agentKey !== null && agents.has(node.agentKey)) : agents.has(node.key);
    return fullBlocks.map((b) => {
      const roots = b.roots.filter((node) => !moved(node));
      return roots.length === b.roots.length ? b : { ...b, roots, movedOut: b.roots.length - roots.length };
    });
  }, [fullBlocks, topPinSet, pinnedWorkspaces, settings.showPinnedSection, settings.pinnedLeaveProject]);

  /** Every node by key, so a flat level pin can resolve a workspace row to the agent it stands for. */
  const nodeByKey = useMemo(() => {
    const map = new Map<string, TreeNode>();
    const walk = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        map.set(node.key, node);
        walk(node.children);
      }
    };
    for (const block of fullBlocks) {
      walk(block.roots);
      for (const node of block.idle ?? []) map.set(node.key, node);
    }
    return map;
  }, [fullBlocks]);

  /**
   * Flat view: every project's top rows in one list, newest first, each naming its project because no
   * header does. The drag group stays the row's own project, so a drop still lands inside that project;
   * only the order differs. Manual order is stored per project, so a manual sort falls back to recency.
   */
  const flatRows = useMemo(() => {
    if (settings.projectGrouping !== "flat") return null;
    const projectOf = new Map<string, string>();
    for (const block of blocks) {
      for (const node of block.roots) projectOf.set(node.key, block.projectKey);
      // Empty workspaces sit in `idle`, not `roots`: without a project header they would vanish.
      for (const node of block.idle ?? []) projectOf.set(node.key, block.projectKey);
    }
    const mode = settings.sortMode === "manual" ? "last_prompt" : settings.sortMode;
    const roots = blocks.flatMap((block) => [...block.roots, ...(block.idle ?? [])]);
    // `keepOrder` true preserves a dragged order; a flat list has none, so pins go by pin time.
    const sorted = hoistLevelPins(sortTreeNodesByMode(roots, mode, nodeMeta), levelPinOrder, false);
    return sorted
      .filter((node) => projectOf.has(node.key))
      .map((node) => ({ node, group: rootGroup(projectOf.get(node.key)!) }));
  }, [blocks, settings.projectGrouping, settings.sortMode, nodeMeta, rootGroup, levelPinOrder]);


  // Top-level rows where nothing, the row's own agent or any below it, was active for the set days.
  const olderRoots = useMemo(() => {
    const keys = new Set<string>();
    if (olderScope === "off" || agentDay.size === 0) return keys;
    const cutoff = Math.floor(Date.now() / DAY_MS) - settings.olderAfterDays;
    for (const block of fullBlocks) {
      if (olderScope === "general" && !isChatProject(block.projectKey)) continue;
      for (const node of block.roots) if (latestActivityDay(node, agentDay, workspaceDay) < cutoff) keys.add(node.key);
      // An empty workspace is a row like any other: it folds once it has been quiet long enough.
      for (const node of block.idle ?? []) {
        if (latestActivityDay(node, agentDay, workspaceDay) < cutoff) keys.add(node.key);
      }
    }
    return keys;
  }, [olderScope, agentDay, workspaceDay, fullBlocks, isChatProject, settings.olderAfterDays]);
  // The set is made again whenever the order changes; the rows only care when its members do.
  const sharedOlder = useRef(olderRoots);
  if (olderRoots.size !== sharedOlder.current.size || [...olderRoots].some((key) => !sharedOlder.current.has(key))) {
    sharedOlder.current = olderRoots;
  }
  const older = sharedOlder.current;
  const isOlderRoot = useCallback((key: string) => older.has(key), [older]);

  const activePath = useMemo(
    () => computeActivePath(fullBlocks, view.active.workspace?.key ?? null, view.active.agent?.key ?? null),
    [fullBlocks, view.active.workspace?.key, view.active.agent?.key],
  );
  const activePathStore = useKeyedStore<ActivePath>(
    useMemo(() => {
      const keys = [...activePath.ancestorProjects, ...activePath.ancestorNodes];
      if (activePath.activeNodeKey) keys.push(activePath.activeNodeKey);
      return new Map(keys.map((key) => [key, activePath] as const));
    }, [activePath]),
  );
  const activeAgent = view.active.agent?.key;
  const activeWorkspace = view.active.workspace?.key;
  const activeProject = activeWorkspace ? workspaceProject.get(activeWorkspace) : undefined;
  const activeKeys = useKeyedStore<true>(
    useMemo(
      () => new Map([activeAgent, activeWorkspace, activeProject].flatMap((key) => (key ? [[key, true] as const] : []))),
      [activeAgent, activeWorkspace, activeProject],
    ),
  );

  // A flat list has no project block to fold the quiet rows into, so the one group at its end takes
  // every row the project view would have folded. The test is the same one `ProjectBlock` uses, so
  // the two views never disagree about what is quiet.
  const flatSplit = useMemo(() => {
    if (!flatRows) return null;
    // Only the row's own last activity decides. The row being open is not activity: letting it count
    // would pull the row out of the group on a click and drop it back in on the next one.
    const isOlder = (key: string) => isOlderRoot(key) && !isLevelPinned(key);
    const live: typeof flatRows = [];
    const inactive: typeof flatRows = [];
    for (const row of flatRows) (isOlder(row.node.key) ? inactive : live).push(row);
    return { live, inactive };
  }, [flatRows, isOlderRoot, activePath, isLevelPinned]);

  // The group opens itself while it holds the active row, as a collapsed project keeps the active
  // path visible, so the row you are working in never hides inside it.
  const flatInactiveOpen = useMemo(() => {
    if (!flatSplit) return false;
    if (collapse.isGroupOpen(FLAT_INACTIVE_KEY)) return true;
    return (
      settings.keepActiveVisibleWhenCollapsed &&
      flatSplit.inactive.some(
        ({ node }) => node.key === activePath.activeNodeKey || activePath.ancestorNodes.has(node.key),
      )
    );
  }, [flatSplit, collapse, settings.keepActiveVisibleWhenCollapsed, activePath]);

  const [reordering, setReordering] = useState(false);
  // A project moves among its own host's projects: a place in another host's section would not show.
  const sectionOf = useCallback(
    (key: string) => blocks.filter((b) => hostOf(b.projectKey) === hostOf(key)),
    [blocks, hostOf],
  );
  const projectIndex = useSharedStore(
    useMemo(() => computeProjectIndex(blocks, hostOf), [blocks, hostOf]),
    (a, b) => a.index === b.index && a.last === b.last,
  );
  const latestMove = useRef<Ctx["moveProject"]>(() => {});
  latestMove.current = (key, delta) => {
    const shown = sectionOf(key).map((b) => rootOf(b.projectKey));
    const host = hostOf(key);
    order.save(reorderSection(baseOrder, move(shown, sectionSaved(baseOrder, host), rootOf(key), delta), host, hiddenRoots));
  };
  const moveProject = useCallback<Ctx["moveProject"]>((key, delta) => latestMove.current(key, delta), []);
  const projectsGroupOf = useCallback((projectKey: string) => projectsGroup(hostOf(projectKey)), [hostOf]);

  // Desktop drag. The pressed item's siblings are measured when the press begins, on the page, so
  // the measures are fresh (react-native-web reports layout only when a size changes, not when a
  // row moves) and taken before the dragged item starts to move.
  const registry = useRef(new Map<string, Map<string, { item: View | null; head: View | null }>>());
  const measured = useRef<{ group: string; blocks: Map<string, BlockLayout> } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragEndedAt = useRef(0);
  const register = useCallback(({ group, key }: DragTarget, part: "item" | "head", node: View | null) => {
    let byKey = registry.current.get(group);
    if (!byKey) registry.current.set(group, (byKey = new Map()));
    const entry = byKey.get(key) ?? { item: null, head: null };
    entry[part] = node;
    if (entry.item || entry.head) byKey.set(key, entry);
    else byKey.delete(key);
  }, []);
  const measureGroup = useCallback((group: string) => {
    const blocks = new Map<string, BlockLayout>();
    measured.current = { group, blocks };
    for (const [key, { item, head }] of registry.current.get(group) ?? []) {
      item?.measureInWindow((_x, y, _w, height) => {
        const prev = blocks.get(key);
        blocks.set(key, { key, y, height, head: prev?.head });
      });
      head?.measureInWindow((_x, _y, _w, height) => {
        const prev = blocks.get(key);
        blocks.set(key, { key, y: prev?.y ?? 0, height: prev?.height ?? height, head: height });
      });
    }
  }, []);
  const groupBlocks = useCallback(
    (group: string) =>
      measured.current?.group === group
        ? [...measured.current.blocks.values()].filter((b) => b.height > 0).sort((x, y) => x.y - y.y)
        : [],
    [],
  );

  // Auto-scroll: while the pointer rests near the top or bottom edge of the list, the list scrolls,
  // so an item can be dragged past a project or session too long to fit on screen. The dragged
  // item's offset counts the scroll as well as the pointer's move, so it stays under the pointer.
  const scrollRef = useRef<ScrollView>(null);
  /** The scroll view's frame, measured for where its edges are on the page. */
  const frameRef = useRef<View>(null);
  const scroll = useRef({ y: 0, top: 0, height: 0, content: 0 });
  const active = useRef<{ target: DragTarget; dy: number; pageY: number; startScroll: number } | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTimer = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => stopTimer, [stopTimer]);
  const offset = (a: NonNullable<typeof active.current>) => a.dy + scroll.current.y - a.startScroll;
  const tick = useCallback(() => {
    const a = active.current;
    const { y, top, height, content } = scroll.current;
    if (!a || height <= 0) return;
    const edge = Math.min(64, height / 4);
    let step = 0;
    if (a.pageY < top + edge) step = -Math.ceil(((top + edge - a.pageY) / edge) * 18);
    else if (a.pageY > top + height - edge) step = Math.ceil(((a.pageY - (top + height - edge)) / edge) * 18);
    if (step === 0) return;
    const next = Math.max(0, Math.min(Math.max(0, content - height), y + Math.max(-18, Math.min(18, step))));
    if (next === y) return;
    scroll.current.y = next;
    scrollRef.current?.scrollTo({ y: next, animated: false });
    setDrag({ group: a.target.group, key: a.target.key, dy: offset(a) });
  }, []);
  const pressedRef = useRef<DragTarget | null>(null);
  const compactRef = useRef(view.layout.compact);
  compactRef.current = view.layout.compact;
  const pressed = useCallback(
    (target: DragTarget) => {
      pressedRef.current = target;
      // Only what a drag could move: measuring makes the browser lay the list out on every press.
      if (!compactRef.current && (isProjectsGroup(target.group) || canDragSessionsRef.current)) measureGroup(target.group);
    },
    [measureGroup],
  );
  const dragMove = useCallback(
    (target: DragTarget, dy: number, pageY: number) => {
      const a = active.current;
      if (!a || a.target.group !== target.group || a.target.key !== target.key) {
        active.current = { target, dy, pageY, startScroll: scroll.current.y };
        frameRef.current?.measureInWindow((_x, top, _w, height) => {
          scroll.current.top = top;
          scroll.current.height = height;
        });
        stopTimer();
        timer.current = setInterval(tick, 16);
      } else {
        a.dy = dy;
        a.pageY = pageY;
      }
      setDrag({ group: target.group, key: target.key, dy: offset(active.current!) });
    },
    [stopTimer, tick],
  );
  /** The index the dragged item would land at among the others; null when it would stay put. */
  const landing = useCallback(
    ({ group, key }: DragTarget, dy: number) => {
      const all = groupBlocks(group);
      const at = dropIndex(all, key, dy);
      if (at < 0 || at === all.findIndex((b) => b.key === key)) return null;
      return { all, at };
    },
    [groupBlocks],
  );
  const dragEnd = useCallback(
    (target: DragTarget, rawDy: number | null) => {
      stopTimer();
      const a = active.current;
      active.current = null;
      setDrag(null);
      dragEndedAt.current = Date.now();
      if (rawDy === null) return;
      const dy = a ? rawDy + scroll.current.y - a.startScroll : rawDy;
      const land = landing(target, dy);
      if (!land) return;
      const shown = land.all.map((b) => b.key);
      if (isProjectsGroup(target.group)) {
        // Within the dragged project's host section; other hosts' places are left as they are.
        const host = hostOf(target.key);
        const next = placeAt(shown.map(rootOf), sectionSaved(baseOrder, host), rootOf(target.key), land.at);
        order.save(reorderSection(baseOrder, next, host, hiddenRoots));
      } else {
        // Only the children shown now: archived sessions do not come back, so they need no place.
        order.saveNodes(target.group, placeAt(shown, [], target.key, land.at));
      }
    },
    [landing, hostOf, order, baseOrder, rootOf, hiddenRoots, stopTimer],
  );
  const dropMark = useMemo((): DropMark | null => {
    if (!drag) return null;
    const land = landing(drag, drag.dy);
    if (!land) return null;
    const others = land.all.filter((b) => b.key !== drag.key);
    if (others.length === 0) return null;
    return land.at < others.length
      ? { group: drag.group, key: others[land.at].key, edge: "top" }
      : { group: drag.group, key: others[others.length - 1].key, edge: "bottom" };
  }, [drag, landing]);
  const guard = useCallback(
    <A extends unknown[]>(fn: (...args: A) => void) =>
      (...args: A) => {
        if (Date.now() - dragEndedAt.current > 400) fn(...args);
      },
    [],
  );

  // The one drag handler, on the list's frame: an ancestor of every row, so react-native-web always
  // asks it, however fast the pointer leaves the pressed row. It moves the item the press began on.
  /** Where the press began on the page. Offsets count from here: PanResponder's own `dy` starts at
   *  the moment the drag is granted, which drops the move that started it (all of it, after a quick
   *  flick), so the item would land short of the pointer. */
  const pressY = useRef(0);
  const lastY = useRef(0);
  const latestDrag = useRef({ dragMove, dragEnd });
  latestDrag.current = { dragMove, dragEnd };
  const step = (target: DragTarget) => latestDrag.current.dragMove(target, lastY.current - pressY.current, lastY.current);
  const stepRef = useRef(step);
  stepRef.current = step;
  const listResponder = useMemo(
    () =>
      PanResponder.create({
        // Runs first on every press in the list (capture goes from the top down), before a row
        // records itself, so a press outside any row leaves nothing to drag.
        onStartShouldSetPanResponderCapture: (e) => {
          pressedRef.current = null;
          pressY.current = lastY.current = e.nativeEvent.pageY;
          return false;
        },
        onMoveShouldSetPanResponderCapture: (_, gesture) => {
          const target = pressedRef.current;
          if (compactRef.current || target === null) return false;
          const isProject = isProjectsGroup(target.group);
          if (Math.abs(gesture.dy) > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx)) {
            return isProject || canDragSessionsRef.current;
          }
          return false;
        },
        onPanResponderGrant: (e) => {
          lastY.current = e.nativeEvent.pageY;
          if (pressedRef.current) stepRef.current(pressedRef.current);
        },
        onPanResponderMove: (e) => {
          lastY.current = e.nativeEvent.pageY;
          if (pressedRef.current) stepRef.current(pressedRef.current);
        },
        onPanResponderRelease: () => {
          const target = pressedRef.current;
          pressedRef.current = null;
          // The release lands where the last move left the pointer.
          if (target) latestDrag.current.dragEnd(target, lastY.current - pressY.current);
        },
        onPanResponderTerminate: () => {
          const target = pressedRef.current;
          pressedRef.current = null;
          if (target) latestDrag.current.dragEnd(target, null);
        },
        onPanResponderTerminationRequest: () => false,
      }).panHandlers,
    [],
  );

  const isProjectOpen = useCallback(
    (projectKey: string) => collapse.isProjectOpen(rootOf(projectKey)),
    [collapse.isProjectOpen, rootOf],
  );
  const toggleProject = useCallback(
    (projectKey: string) => collapse.toggleProject(rootOf(projectKey)),
    [collapse.toggleProject, rootOf],
  );
  // Rows hear about folds from here (`useFolds`), so folding one re-renders that row, not all of them.
  const folds = useValueStore(
    useMemo(
      () => ({ isProjectOpen, isNodeOpen: collapse.isNodeOpen, isGroupOpen: collapse.isGroupOpen }),
      [isProjectOpen, collapse.isNodeOpen, collapse.isGroupOpen],
    ),
  );
  const openContextMenu = useCallback(
    (title: string, x: number, y: number, items: readonly ContextMenuItem[]) => {
      setContextMenu({ title, x, y, items });
    },
    [],
  );

  const subagents = useProviderSubagents(settings.showRunningItems);
  // Opening a session counts as seeing its failed sub-agents.
  const activeAgentRef = view.active.agent ?? null;
  const acknowledge = subagents.acknowledge;
  useEffect(() => {
    if (activeAgentRef) acknowledge(activeAgentRef);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAgentRef?.key, subagents.byHost]);

  const lanes = useMemo(() => {
    const collapsedNodes = new Set<string>();
    const collectCollapsed = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        if (node.children.length > 0 && !collapse.isNodeOpen(node.key, true)) {
          collapsedNodes.add(node.key);
        }
        collectCollapsed(node.children);
      }
    };
    const all = new Map<string, Lane>();
    for (const block of blocks) {
      if (!isProjectOpen(block.projectKey)) continue;
      collectCollapsed(block.roots);
      for (const [key, lane] of checkoutLanes(block.roots, collapsedNodes, rowWorktree)) all.set(key, lane);
    }
    return all;
  }, [blocks, isProjectOpen, collapse.isNodeOpen, rowWorktree]);
  const lane = useSharedStore<Lane>(lanes, (a, b) => a.joinAbove === b.joinAbove && a.joinBelow === b.joinBelow);
  const summaries = useMemo(() => {
    const byKey = new Map<string, { label: string; worktreePath: string | null }>();
    for (const b of rowBranches.values()) byKey.set(b.key, b);
    const all = new Map<string, BranchBelow[]>();
    for (const block of fullBlocks) {
      for (const [node, counts] of branchesBelow(block.roots, (key) => rowBranches.get(key)?.key ?? null)) {
        all.set(node, counts.map(({ key, count }) => ({ ...byKey.get(key)!, count })));
      }
    }
    return all;
  }, [fullBlocks, rowBranches]);
  const branchesBelowStore = useSharedStore<readonly BranchBelow[]>(
    summaries,
    (a, b) => a.length === b.length && a.every((x, i) => x.label === b[i].label && x.worktreePath === b[i].worktreePath && x.count === b[i].count),
  );

  const { t: te } = useTranslation(extText);
  const { t } = useTranslation(sidebarText);
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION);
  // Ahead of `selection` by the anchor of the last plain click, which is not rendered.
  const selectionRef = useRef(selection);
  const renderedSelection = useRef(selection);
  if (renderedSelection.current !== selection) selectionRef.current = renderedSelection.current = selection;
  const rowDescriptorsRef = useRef(new Map<string, SelectedRowDescriptor>());
  const [descriptorTick, setDescriptorTick] = useState(0);

  const visibleRowKeys = useMemo(
    () =>
      reordering
        ? []
        : flattenVisibleRowKeys(
            blocks,
            // A flat list draws every row, so no project is folded: counting them as folded would skip
            // rows the user can see when selecting.
            settings.projectGrouping === "flat" ? ALWAYS_OPEN : isProjectOpen,
            collapse.isNodeOpen,
            activePath,
            settings.keepActiveVisibleWhenCollapsed,
          ),
    [reordering, blocks, settings.projectGrouping, isProjectOpen, collapse.isNodeOpen, activePath, settings.keepActiveVisibleWhenCollapsed],
  );
  const visibleRowKeysRef = useRef(visibleRowKeys);
  visibleRowKeysRef.current = visibleRowKeys;

  const allTreeKeys = useMemo(() => {
    const keys = new Set<string>();
    const collect = (nodes: readonly TreeNode[]) => {
      for (const node of nodes) {
        keys.add(node.key);
        collect(node.children);
      }
    };
    for (const block of fullBlocks) collect(block.roots);
    return keys;
  }, [fullBlocks]);

  useEffect(() => {
    setSelection((prev) => pruneSelection(prev, allTreeKeys));
  }, [allTreeKeys]);

  const setRowDescriptor = useCallback((key: string, descriptor: SelectedRowDescriptor | null) => {
    const map = rowDescriptorsRef.current;
    const prev = map.get(key) ?? null;
    if (descriptor) {
      map.set(key, descriptor);
    } else {
      map.delete(key);
    }
    const changed =
      (prev === null) !== (descriptor === null) ||
      (prev !== null &&
        descriptor !== null &&
        (prev.label !== descriptor.label ||
          prev.pinned !== descriptor.pinned ||
          prev.canArchive !== descriptor.canArchive ||
          prev.worktree !== descriptor.worktree ||
          prev.hasChanges !== descriptor.hasChanges ||
          prev.activeTurn !== descriptor.activeTurn ||
          prev.copyRefId !== descriptor.copyRefId ||
          prev.workspaceRef?.key !== descriptor.workspaceRef?.key ||
          prev.agentRef?.key !== descriptor.agentRef?.key));
    if (changed && selectionRef.current.selected.has(key)) {
      setDescriptorTick((n) => n + 1);
    }
  }, []);

  const clearSelection = useCallback(() => {
    setSelection(EMPTY_SELECTION);
  }, []);

  const removeSelectedKeys = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const drop = new Set(keys);
    setSelection((prev) => {
      const nextSelected = new Set<string>();
      for (const k of prev.selected) {
        if (!drop.has(k)) nextSelected.add(k);
      }
      return {
        selected: nextSelected,
        anchor: prev.anchor && !drop.has(prev.anchor) ? prev.anchor : null,
        mode: nextSelected.size > 0 ? prev.mode : false,
      };
    });
  }, []);

  const selectAllVisible = useCallback(() => {
    const keys = visibleRowKeysRef.current;
    setSelection({
      selected: new Set(keys),
      anchor: keys[0] ?? null,
      mode: selectionRef.current.mode,
    });
  }, []);

  const handleRowSelect = useCallback((key: string, modifiers: SelectionModifiers): boolean => {
    const previous = selectionRef.current;
    const { next, shouldOpen } = applyRowSelectionClick(previous, key, visibleRowKeysRef.current, modifiers);
    selectionRef.current = next;
    if (shouldCommitSelectionState(previous, next)) setSelection(next);
    return shouldOpen;
  }, []);

  const toggleSelectRow = useCallback((key: string, enterMode = false) => {
    setSelection((prev) => {
      const next = toggleRowSelection(prev, key, enterMode);
      selectionRef.current = next;
      return next;
    });
  }, []);

  const isSelected = useCallback((key: string) => selection.selected.has(key), [selection.selected]);
  const selectionActive = selection.selected.size > 0 || selection.mode;

  const selectedItems = useMemo(() => {
    void descriptorTick;
    if (selection.selected.size === 0) return [];
    const ordered: SelectedRowDescriptor[] = [];
    const seen = new Set<string>();
    for (const key of visibleRowKeys) {
      if (!selection.selected.has(key)) continue;
      const desc = rowDescriptorsRef.current.get(key);
      if (desc) {
        ordered.push(desc);
        seen.add(key);
      }
    }
    for (const key of selection.selected) {
      if (seen.has(key)) continue;
      const desc = rowDescriptorsRef.current.get(key);
      if (desc) ordered.push(desc);
    }
    return ordered;
  }, [selection.selected, visibleRowKeys, descriptorTick]);

  const batch = useBatchController({
    selectedItems,
    setTopPinned: collapse.setTopPinned,
    clearSelection,
    removeKeys: removeSelectedKeys,
  });

  const { unreadUnder, unreadInProject, markRead } = useMarkRead(fullBlocks, agentRefs);

  // Archiving a whole group: select its rows, wait until each has drawn and registered what
  // archiving it takes, then open the batch dialog. Cancelling it drops the selection again.
  const [groupArchive, setGroupArchive] = useState<readonly string[] | null>(null);
  const groupArchiveOpen = useRef(false);
  const archiveRows = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const next: SelectionState = { selected: new Set(keys), anchor: keys[0] ?? null, mode: true };
    selectionRef.current = next;
    setSelection(next);
    setGroupArchive(keys);
  }, []);
  const { openArchive, closeArchive } = batch;
  const openArchiveRef = useRef(openArchive);
  openArchiveRef.current = openArchive;
  useEffect(() => {
    if (!groupArchive) return;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      // A row that never draws (its data gone meanwhile) must not hold the dialog back for long.
      const ready = groupArchive.every((key) => rowDescriptorsRef.current.has(key));
      if (!ready && Date.now() - started < 1000) {
        timer = setTimeout(check, 50);
        return;
      }
      setGroupArchive(null);
      groupArchiveOpen.current = true;
      openArchiveRef.current();
    };
    timer = setTimeout(check, 0);
    return () => clearTimeout(timer);
  }, [groupArchive]);
  const closeBatchArchive = useCallback(() => {
    closeArchive();
    if (groupArchiveOpen.current) {
      groupArchiveOpen.current = false;
      clearSelection();
    }
  }, [closeArchive, clearSelection]);

  // The controller is a new object on every render.
  const batchRef = useRef(batch);
  batchRef.current = batch;
  const openBatchContextMenu = useCallback(
    (x: number, y: number) => {
      const count = selectionRef.current.selected.size;
      if (count === 0) return;
      openContextMenu(te("batchMenuTitle", { n: count }), x, y, batchRef.current.buildBatchMenuItems());
    },
    [openContextMenu, te],
  );

  // Escape clears multiselect on web/Electron when no modal or context menu is open.
  useEffect(() => {
    if (!selectionActive || batch.archiveOpen || batch.broadcastOpen || contextMenu) return;
    const target = globalThis as unknown as {
      addEventListener?: (type: string, fn: (e: { key?: string }) => void) => void;
      removeEventListener?: (type: string, fn: (e: { key?: string }) => void) => void;
    };
    const onKey = (e: { key?: string }) => {
      if (e.key === "Escape") clearSelection();
    };
    target.addEventListener?.("keydown", onKey);
    return () => target.removeEventListener?.("keydown", onKey);
  }, [selectionActive, batch.archiveOpen, batch.broadcastOpen, contextMenu, clearSelection]);

  const startReorder = useCallback(() => {
    clearSelection();
    setReordering(true);
  }, [clearSelection]);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const dragState = useMemo<DragState>(
    () => ({ drag, dropMark }),
    [drag, dropMark],
  );

  // By value: Paseo hands over a new theme object with the same colors.
  const colors = JSON.stringify(view.theme.colors);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const p = useMemo(() => palette(view.theme.colors), [colors]);
  const selectedCount = selection.selected.size;
  const terminalInTree = useCallback((workspaceKey: string) => workspaceRefs.has(workspaceKey), [workspaceRefs]);

  // A jump to a row: the project opens, the row lights up for a moment and scrolls into view.
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);
  const reveal = useCallback(
    (projectKey: string, rowKey: string) => {
      if (!folds.get().isProjectOpen(projectKey)) toggleProject(projectKey);
      setFlashKey(rowKey);
      if (flashTimer.current) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlashKey(null), FLASH_MS);
    },
    [folds, toggleProject],
  );
  const scrollToRow = useCallback((key: string) => {
    let head: View | null = null;
    for (const byKey of registry.current.values()) {
      head = byKey.get(key)?.head ?? null;
      if (head) break;
    }
    const frame = frameRef.current;
    if (!head || !frame) return;
    head.measureInWindow((_x, y, _w, h) => {
      frame.measureInWindow((_fx, top, _fw, height) => {
        if (height <= 0 || (y >= top && y + h <= top + height)) return;
        const next = Math.max(0, scroll.current.y + (y - top) - height / 3);
        scroll.current.y = next;
        scrollRef.current?.scrollTo({ y: next, animated: true });
      });
    });
  }, []);

  const nodeLookup = useKeyedStore(nodeByKey);
  const { navigation } = view;
  const { compact } = view.layout;
  const ctx: Ctx = useMemo(
    () => ({
      navigation,
      hostLabel,
      lane,
      branchesBelow: branchesBelowStore,
      projectsGroup: projectsGroupOf,
      p,
      g,
      settings,
      activePath: activePathStore,
      activeKeys,
      compact,
      workspaceRefs,
      projectRefs,
      agentRefs,
      agentWorkspace,
      workspaceProject,
      workspaceTerminals: terminalStore,
      descendantSummary: summaryStore,
      workspaceStatus: rowStatusStore,
      projectPendingPermissions: pendingStore,
      projectUrgent: urgentStore,
      backgroundWork,
      busyAgents,
      worktrees,
      retitleAvailable,
      hasPendingPermission,
      subagents,
      subscribeFolds: folds.subscribe,
      isProjectOpen: (key) => folds.get().isProjectOpen(key),
      isNodeOpen: (key, hasChildren) => folds.get().isNodeOpen(key, hasChildren),
      toggleProject,
      toggleNode: collapse.toggleNode,
      isGroupOpen: (key) => folds.get().isGroupOpen(key),
      toggleGroup: collapse.toggleGroup,
      isLevelPinned,
      // A flat list has no project level, so its level pin puts the row in the pinned section. That
      // section keys agents, and a workspace row is moved by its carrier agent, so resolve to that.
      toggleLevelPin:
        settings.projectGrouping === "flat"
          ? (key: string) => {
              const pinKey = flatPinKey(key, nodeLookup);
              collapse.setTopPinned([pinKey], !isTopPinned(pinKey));
            }
          : collapse.toggleLevelPin,
      nodeByKey: nodeLookup,
      isTopPinned,
      setTopPinned: collapse.setTopPinned,
      isChatProject,
      isOlderRoot,
      flashKey,
      reveal,
      scrollToRow,
      openContextMenu,
      canDragSessions,
      reordering,
      startReorder,
      moveProject,
      projectIndex,
      register,
      pressed,
      guard,
      rootGroup,
      selectionActive,
      pinnedScope: false,
      selectedCount,
      isSelected,
      handleRowSelect,
      toggleSelectRow,
      setRowDescriptor,
      openBatchContextMenu,
      archiveRows,
      unreadUnder,
      unreadInProject,
      markRead,
    }),
    [
      navigation,
      compact,
      hostLabel,
      lane,
      branchesBelowStore,
      projectsGroupOf,
      p,
      g,
      settings,
      activePathStore,
      activeKeys,
      workspaceRefs,
      projectRefs,
      agentRefs,
      agentWorkspace,
      workspaceProject,
      terminalStore,
      summaryStore,
      rowStatusStore,
      pendingStore,
      urgentStore,
      backgroundWork,
      busyAgents,
      worktrees,
      retitleAvailable,
      hasPendingPermission,
      subagents,
      folds,
      nodeLookup,
      toggleProject,
      collapse.toggleNode,
      collapse.toggleGroup,
      isLevelPinned,
      collapse.toggleLevelPin,
      isTopPinned,
      collapse.setTopPinned,
      isChatProject,
      isOlderRoot,
      flashKey,
      reveal,
      scrollToRow,
      openContextMenu,
      canDragSessions,
      reordering,
      startReorder,
      moveProject,
      projectIndex,
      register,
      pressed,
      guard,
      rootGroup,
      selectionActive,
      selectedCount,
      isSelected,
      handleRowSelect,
      toggleSelectRow,
      setRowDescriptor,
      openBatchContextMenu,
      archiveRows,
      unreadUnder,
      unreadInProject,
      markRead,
    ],
  );


  // A flat list has no project header above its rows, so they drop the step that header's rail
  // takes, as pinned rows do.
  const flatCtx: Ctx = useMemo(() => {
    const step = ctx.g.indentStep;
    return { ...ctx, g: { ...ctx.g, slotX: (depth: number) => ctx.g.slotX(depth) - step, connectorX: (column: number) => ctx.g.connectorX(column) - step } };
  }, [ctx]);

  // Pinned rows are the tree's own rows, drawn again in the pinned section. They fold on their
  // own (a saved group per row), are not dragged or measured, and leave the project's copy to
  // carry the row's selection details and jump highlight.
  const pinnedCtx: Ctx = useMemo(() => {
    const step = ctx.g.indentStep;
    return {
      ...ctx,
      pinnedScope: true,
      g: { ...ctx.g, slotX: (depth: number) => ctx.g.slotX(depth) - step, connectorX: (column: number) => ctx.g.connectorX(column) - step },
      lane: NO_LANES,
      isNodeOpen: (key: string) => ctx.isGroupOpen(`pin:${key}`),
      toggleNode: (key: string) => ctx.toggleGroup(`pin:${key}`),
      canDragSessions: false,
      register: () => {},
      pressed: () => {},
      setRowDescriptor: () => {},
      flashKey: null,
    };
  }, [ctx]);
  const renderPinnedTreeRow = useCallback(
    (nodeKey: string) => {
      const node = nodeByKey.get(nodeKey);
      return node ? <PinnedTreeRow key={`pin:${nodeKey}`} node={node} ctx={pinnedCtx} /> : null;
    },
    [nodeByKey, pinnedCtx],
  );

  return (
    <View style={{ flex: 1 }}>
    <TerminalIndexWatcher inTree={terminalInTree} onChange={setWorkspaceTerminals} />
    <View ref={frameRef} style={{ flex: 1 }} {...listResponder}>
    <DragStateContext.Provider value={dragState}>
    <ScrollView
      ref={scrollRef}
      style={{ flex: 1 }}
      // No text selection: a drag that starts on selected text becomes the browser's own drag of
      // that text, and the pointer events this list needs stop coming.
      // userSelect is a web style React Native's types leave out of ViewStyle.
      contentContainerStyle={{ paddingLeft: 8, paddingRight: 0, paddingTop: 4, paddingBottom: 12, userSelect: "none" } as ViewStyle}
      scrollEventThrottle={16}
      onScroll={(e) => {
        scroll.current.y = e.nativeEvent.contentOffset.y;
      }}
      onLayout={(e) => {
        scroll.current.height = e.nativeEvent.layout.height;
      }}
      onContentSizeChange={(_w, h) => {
        scroll.current.content = h;
      }}
    >
      {reordering ? (
        <ReorderBar
          p={p}
          canReset={order.saved.length > 0}
          onReset={() => order.save([])}
          onDone={() => setReordering(false)}
        />
      ) : null}
      {!reordering ? (
        <PinnedSection
          view={view}
          p={p}
          g={g}
          settings={settings}
          resolveRootAgent={resolveRootAgent}
          hasPendingPermission={hasPendingPermission}
          onOpenContextMenu={openContextMenu}
          renderTreeRow={renderPinnedTreeRow}
          topPins={collapse.state.topPins}
          setTopPinned={collapse.setTopPinned}
        />
      ) : null}
      {flatSplit
        ? (
          <>
          {flatSplit.live.map(({ node, group }, i) => (
            <Node
              key={node.key}
              node={node}
              group={group}
              depth={0}
              place={null}
              trailContinues={NO_TRAIL}
              trailLast={i === flatSplit.live.length - 1 && flatSplit.inactive.length === 0}
              ctx={flatCtx}
            />
          ))}
          {flatSplit.inactive.length > 0 ? (
            <TrailContext.Provider value={EMPTY_LAST_TRAIL}>
              <FoldGroupRow
                label={t("inactiveGroup", { n: flatSplit.inactive.length })}
                open={flatInactiveOpen}
                onPress={() => ctx.toggleGroup(FLAT_INACTIVE_KEY)}
                onArchiveAll={() => {
                  // The rows register what archiving them takes only once drawn.
                  if (!ctx.isGroupOpen(FLAT_INACTIVE_KEY)) ctx.toggleGroup(FLAT_INACTIVE_KEY);
                  ctx.archiveRows(flatSplit.inactive.map((row) => row.node.key));
                }}
                ctx={flatCtx}
              />
            </TrailContext.Provider>
          ) : null}
          {flatInactiveOpen
            ? flatSplit.inactive.map(({ node }, i) => (
                <Node
                  key={node.key}
                  node={node}
                  group={FLAT_INACTIVE_KEY}
                  depth={1}
                  place={null}
                  trailContinues={IDLE_CONTINUES}
                  trailLast={i === flatSplit.inactive.length - 1}
                  ctx={flatCtx}
                />
              ))
            : null}
          </>
        )
        : blocks.map((project, i) => {
        const host = hostOf(project.projectKey);
        const first = host !== null && (i === 0 || hostOf(blocks[i - 1].projectKey) !== host);
        return (
          <Fragment key={project.projectKey}>
            {first ? <HostHeader hostId={host} first={i === 0} ctx={ctx} /> : null}
            <ProjectBlock project={project} ctx={ctx} />
          </Fragment>
        );
      })}
      {reordering || !settings.showGeneral ? null : <GeneralPlaceholder chatDir={chatDir} view={view} p={p} g={g} />}
      {reordering ? null : <HiddenProjects hidden={order.hidden} p={p} />}
    </ScrollView>
    </DragStateContext.Provider>
    </View>
    {selectionActive && !reordering ? (
      <BatchActionBar
        count={selection.selected.size}
        totalVisible={visibleRowKeys.length}
        controller={batch}
        onSelectAllVisible={selectAllVisible}
        onClear={clearSelection}
        p={p}
      />
    ) : null}
    <BatchArchiveModal
      open={batch.archiveOpen}
      items={selectedItems}
      onClose={closeBatchArchive}
      onArchivedKeys={removeSelectedKeys}
      p={p}
    />
    <BatchBroadcastModal
      open={batch.broadcastOpen}
      items={selectedItems}
      onClose={batch.closeBroadcast}
      p={p}
    />
    <ContextMenuHost
      menu={contextMenu}
      compact={view.layout.compact}
      onClose={closeContextMenu}
      p={p}
    />
    </View>
  );
}

/** The key the pinned section moves a row by: its carrier agent for a workspace row, else the row itself. */
function flatPinKey(key: string, nodeByKey: Ctx["nodeByKey"]): string {
  const node = nodeByKey.get(key);
  return node?.kind === "workspace" && node.agentKey ? node.agentKey : key;
}
