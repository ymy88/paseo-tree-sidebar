// The two kinds of session row: a workspace row (its first agent) and an agent row, with their menus.
import { memo, useEffect, useMemo, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent, usePaseo, useTranslation, useWorkspace, type TerminalRef } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { worktreeKey, type WorktreeInfo } from "../../shared/project-rpc";
import { type Lane, type TreeNode } from "../../shared/tree";
import { shownBranches } from "../../shared/sidebar-perf";
import { worktreeBadge, worktreeColor, type Palette, type WorktreeBadgeSpec } from "../look";
import { shortCount } from "../../shared/sidebar-logic";
import { CardDiff, CardLine, CardTitle } from "./hover-card";
import {
  ProviderMark,
  StatusMark,
  WorktreeBadge,
  WorktreeBar,
  WorktreeBranchText,
  WorktreeMark,
  agentBucket,
  isAgentTurnActive,
  mostUrgent,
  URGENT,
  workspaceIndicator,
} from "../marks";
import type { Bucket } from "../look";
import { ArchiveModal, useArchive, type ArchiveTarget, NO_EMPTIED } from "../archive";
import { RenameModal, renameFallback, useAgentRename, useCarrierRename } from "../rename";
import { runAiRetitle } from "../retitle";
import { sidebarText } from "../sidebar-strings";
import { useKeyed } from "../keyed-store";
import { type ContextMenuItem } from "../sidebar/context-menu";
import { extText } from "../sidebar/ext-strings";
import { workspaceCustomTitle, workspaceRowLabel } from "../workspace-naming";
import { type BranchBelow, type Ctx, type RunningBadge } from "./context";
import {
  FlatProjectChip,
  FolderChip,
  HostChip,
  ForeignProjectChip,
  PinnedProjectChip,
  ProjectName,
  SUB_LINE,
  SubLine,
  pinnedProject,
  readSelectionModifiers,
  Row,
  RowCapsule,
  HoverActions,
  levelPinItem,
  PinMark,
  titleStyle,
  Glyph,
} from "./row";

/** Whether `TerminalChips` shows anything for this workspace. */
function hasTerminalChips(workspaceKey: string, ctx: Ctx): boolean {
  const entry = ctx.workspaceTerminals.get(workspaceKey);
  return !!entry && entry.scripts.length + entry.terminals.length > 0;
}

/** Counts of a workspace's open terminals and scripts; each opens the first of its kind. */
export function TerminalChips({ workspaceKey, height, ctx }: { workspaceKey: string; height?: number; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  const entry = ctx.workspaceTerminals.get(workspaceKey);
  if (!entry) return null;
  const chip = (refs: readonly TerminalRef[], icon: string, label: string) =>
    refs.length > 0 ? (
      <Pressable
        key={icon}
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={4}
        onPress={() => ctx.view.navigation.openTerminal(refs[0])}
        style={{ flexDirection: "row", alignItems: "center", gap: 2, height: height ?? ctx.g.titleLine }}
      >
        <Icon name={icon} size={11} color={ctx.p.muted} />
        <Text style={{ fontSize: 11, color: ctx.p.muted, fontVariant: ["tabular-nums"] }}>{refs.length}</Text>
      </Pressable>
    ) : null;
  return (
    <>
      {chip(entry.scripts, "Play", t("scriptsOpen", { n: entry.scripts.length }))}
      {chip(entry.terminals, "SquareTerminal", t("terminalsOpen", { n: entry.terminals.length }))}
    </>
  );
}

export const WorkspaceRow = memo(function WorkspaceRow({
  node,
  depth,
  open,
  lane,
  runningBadge,
  ctx,
}: {
  node: Extract<TreeNode, { kind: "workspace" }>;
  depth: number;
  open: boolean;
  /** Null with no badge. When it joins the row above, the badge shrinks to its icon on the title line. */
  lane: Lane | null;
  runningBadge: RunningBadge | null;
  ctx: Ctx;
}) {
  const reference = ctx.workspaceRefs.get(node.key);
  const ws = useWorkspace(reference ?? node.key, (w) => ({
    label: w.title ?? w.name,
    title: w.title,
    customTitle: workspaceCustomTitle(w),
    branch: w.branch,
    directory: w.directory,
    indicator: w.indicator,
    kind: w.kind,
    pinned: w.pinnedAt !== null,
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
  }));
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const summary = useKeyed(ctx.descendantSummary, node.key);
  const rowStatus = useKeyed(ctx.workspaceStatus, node.key);
  const hasActiveDescendants = summary?.hasActiveDescendants ?? false;
  const below: Bucket = !open ? (summary?.urgentBelow ?? "done") : "done";
  // The row stands for the whole workspace: it opens the workspace (Paseo restores its last tab)
  // and is active whenever the focused agent has no row of its own here. With no agent it is an
  // empty-workspace row, the one kind of row that is not an agent.
  const rootAgent = node.agentKey ? ctx.agentRefs.get(node.agentKey) : undefined;
  const active = ctx.activePath.activeNodeKey === node.key;
  const root = useAgent(rootAgent ?? node.key, (a) => ({
    provider: a.provider,
    title: a.title,
  }));
  // One name per row: the workspace's own title when it has one (usually the better, AI-made
  // one), else the agent's name, else the name Paseo derives. Renaming here sets both.
  const label = ws
    ? workspaceRowLabel({ customTitle: ws.customTitle, name: ws.label, singleAgent: !!rootAgent && agentsIn(ctx, node.key) === 1, agentTitle: root?.title })
    : undefined;
  // Pinned on the agent; a workspace pinned before pins moved to agents still counts.
  const rowPinned = ws ? (rootAgent ? ctx.isTopPinned(rootAgent.key) || ws.pinned : ws.pinned) : false;
  // Archiving an agent row archives the agent (and, in Paseo, its sub-sessions) and nothing else:
  // its workspace stays, as an empty row, until it is cleaned up on purpose. Cleaning up is the
  // archive of an empty row, or the owning row's "clean up worktree" once nothing runs there.
  const workspaceTarget: ArchiveTarget | null = useMemo(
    () =>
      reference && ws
        ? {
            kind: "workspace",
            ref: reference,
            rootAgent: null,
            worktree: ws.kind === "worktree",
            hasChanges: (ws.additions ?? 0) + (ws.deletions ?? 0) > 0,
            emptied: NO_EMPTIED,
          }
        : null,
    [reference, ws?.kind, ws?.additions, ws?.deletions],
  );
  // Archiving the row archives every agent in the workspace: its own and its tabs.
  const tabs = node.tabs;
  const target: ArchiveTarget | null = useMemo(() => {
    if (!rootAgent) return workspaceTarget;
    const also = (tabs ?? []).flatMap((key) => ctx.agentRefs.get(key) ?? []);
    return { kind: "agent", ref: rootAgent, also, emptied: NO_EMPTIED };
  }, [rootAgent, tabs, ctx.agentRefs, workspaceTarget]);
  const archive = useArchive(target);
  const cleanup = useArchive(rootAgent && ws?.kind === "worktree" ? workspaceTarget : null);
  const rename = useCarrierRename(reference ?? null, rootAgent ?? null, ws?.title ?? null);
  const beginRename = rename.begin;
  const togglePin = () => {
    if (!reference) return;
    const work: Promise<unknown>[] = [];
    if (rootAgent) {
      ctx.setTopPinned([rootAgent.key], !rowPinned);
      if (rowPinned && ws?.pinned) work.push(paseo.workspaces.ref(reference).setPinned(false));
    } else {
      work.push(paseo.workspaces.ref(reference).setPinned(!rowPinned));
    }
    Promise.all(work).catch(() => toast.error(te("pinFailed")));
  };
  const open_ = () => reference && ctx.view.navigation.openWorkspace(reference);
  const anyTurn = rowStatus?.activeTurn ?? false;
  const canArchive = ws ? (rootAgent ? !anyTurn : ws.indicator !== "running") && !hasActiveDescendants : false;
  // A worktree goes only when no session runs in it or under its row.
  const canCleanUp = ws ? ws.indicator !== "running" && !anyTurn && !hasActiveDescendants : false;
  const rowSelected = ctx.isSelected(node.key);
  const setRowDescriptor = ctx.setRowDescriptor;
  useEffect(() => {
    if (!ws || !reference || label === undefined) {
      setRowDescriptor(node.key, null);
      return;
    }
    setRowDescriptor(node.key, {
      key: node.key,
      kind: "workspace",
      label,
      workspaceRef: reference,
      agentRef: rootAgent ?? null,
      pinned: rowPinned,
      canArchive,
      worktree: ws.kind === "worktree",
      hasChanges: (ws.additions ?? 0) + (ws.deletions ?? 0) > 0,
      archiveTarget: target,
      activeTurn: Boolean(anyTurn || ws.indicator === "running"),
      copyRefId: rootAgent ? rootAgent.id : reference.id,
    });
  }, [
    setRowDescriptor,
    node.key,
    rowPinned,
    ws?.kind,
    ws?.additions,
    ws?.deletions,
    ws?.indicator,
    reference,
    label,
    rootAgent,
    canArchive,
    target,
    anyTurn,
  ]);
  useEffect(() => () => setRowDescriptor(node.key, null), [setRowDescriptor, node.key]);
  if (!ws || !reference || label === undefined) return null;
  const { p, g, settings } = ctx;
  const totalChildren = summary?.totalCount ?? 0;
  // One mark per state any agent of the workspace is in (folded rows below count too); a quiet dot
  // when none is urgent.
  const own = rowStatus?.buckets ?? [];
  const found = [...own, workspaceIndicator(ws.indicator, own.includes("attention") ? "attention" : null), below];
  const buckets: readonly Bucket[] = URGENT.filter((b) => found.includes(b));
  const marks = buckets.length > 0 ? buckets : (["done"] as const);
  const modal = target ? (
    <ArchiveModal
      state={archive}
      title={label}
      target={target}
      descendants={totalChildren}
      danger={target.kind === "workspace" && target.worktree}
      p={p}
    />
  ) : null;
  const cleanupModal = workspaceTarget ? (
    <ArchiveModal
      state={cleanup}
      title={label}
      warning={[t(workspaceTarget.hasChanges ? "archiveWorktreeChanges" : "archiveWorktree"), t("cleanUpWorktreeAgents")]
        .map((part) => `• ${part}`)
        .join("\n")}
      danger
      labels={{ heading: t("cleanUpWorktreeTitle"), icon: "FolderX", confirm: t("cleanUpWorktree"), pending: t("archiving"), cancel: t("cancel") }}
      p={p}
    />
  ) : null;
  const canRetitle = ctx.retitleAvailable(reference.hostId);
  const triggerAiRetitle = () => runAiRetitle(paseo, reference, rootAgent?.id, toast, te);
  const renameModal = (
    <RenameModal
      state={rename}
      fallback={renameFallback(ws.branch, ws.directory)}
      p={p}
      onAiRetitle={canRetitle ? triggerAiRetitle : undefined}
    />
  );
  // A branch only says something when the row works in its own worktree; rows on the project's
  // checkout would all repeat the same branch.
  const worktree = ctx.worktrees.get(worktreeKey(reference.hostId, ws.directory)) ?? null;
  const badge = worktreeBadge(worktree);
  const showBadge = !lane?.joinAbove;
  const badgeMode = settings.worktreeBadgeMode;
  const showFullBadge = badgeMode === "full" && showBadge;
  const showIconBadge = badgeMode === "icon" || (badgeMode === "full" && !showBadge);

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "select",
        label: rowSelected ? te("deselectItem") : te("selectItem"),
        icon: rowSelected ? "Square" : "CheckSquare",
        onPress: () => ctx.toggleSelectRow(node.key, true),
      },
      // One pin. In a flat list the level pin is the top pin and is also the hover button, so this
      // item would only repeat it; grouped, the two are different scopes and both stay.
      ...(ctx.settings.projectGrouping === "flat"
        ? []
        : [
            {
              id: "pin",
              label: rowPinned ? te("unpin") : te("pin"),
              icon: rowPinned ? "PinOff" : "Pin",
              separatorBefore: true,
              onPress: togglePin,
            } as ContextMenuItem,
          ]),
      levelPinItem(node.key, ctx, te),
    ];
    const unread = ctx.unreadUnder(node.key);
    if (unread.length > 0) {
      items.push({
        id: "mark-read",
        label: unread.length === 1 ? t("markRead") : t("markReadBelow", { n: unread.length }),
        icon: "CheckCheck",
        onPress: () => ctx.markRead(unread),
      });
    }
    items.push(
      {
        id: "rename",
        label: t("rename"),
        icon: "Pencil",
        onPress: beginRename,
      },
    );

    if (canRetitle) {
      items.push({
        id: "ai-retitle",
        label: te("aiRetitle"),
        icon: "Sparkles",
        onPress: triggerAiRetitle,
      });
    }
    if (totalChildren > 0) {
      items.push({
        id: "toggle-children",
        label: open ? te("collapseChildren", { n: totalChildren }) : te("expandChildren", { n: totalChildren }),
        icon: open ? "ChevronUp" : "ChevronDown",
        onPress: () => ctx.toggleNode(node.key, true),
      });
    }
    items.push(
      {
        id: "copy-path",
        label: te("copyPath"),
        icon: "Folder",
        separatorBefore: true,
        onPress: () => {
          copyText(ws.directory).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "copy-ref",
        label: te("copyRef"),
        icon: "Copy",
        onPress: () => {
          const text = rootAgent ? `${ws.label} (${rootAgent.id})` : `${ws.label} (${reference.id})`;
          copyText(text).then(() => toast.show(te("copiedRef"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "archive",
        label: t("archive"),
        icon: "Archive",
        separatorBefore: true,
        disabled: !canArchive,
        disabledReason: !canArchive ? te("archiveBlocked") : undefined,
        danger: true,
        onPress: archive.begin,
      },
    );
    if (rootAgent && ws.kind === "worktree") {
      items.push({
        id: "clean-up-worktree",
        label: t("cleanUpWorktree"),
        icon: "FolderX",
        disabled: !canCleanUp,
        disabledReason: !canCleanUp ? te("archiveBlocked") : undefined,
        danger: true,
        onPress: cleanup.begin,
      });
    }
    return items;
  };

  return (
    <>
    {modal}
    {cleanupModal}
    {renameModal}
    <Row
      depth={depth}
      active={active}
      selected={rowSelected}
      onToggleSelect={() => ctx.toggleSelectRow(node.key)}
      label={t("openRow", { name: label })}
      onPress={(e) => {
        if (ctx.handleRowSelect(node.key, readSelectionModifiers(e))) open_();
      }}
      onLongPress={() =>
        rowSelected && ctx.selectedCount > 0
          ? ctx.openBatchContextMenu(16, 16)
          : ctx.openContextMenu(label, 16, 16, buildMenuItems())
      }
      onContextMenu={(x, y) =>
        rowSelected && ctx.selectedCount > 0
          ? ctx.openBatchContextMenu(x, y)
          : ctx.openContextMenu(label, x, y, buildMenuItems())
      }
      card={() => (
        <>
          <CardTitle
            mark={rootAgent && root?.provider ? <ProviderMark provider={root.provider} p={p} /> : <Glyph name="FolderGit2" ctx={ctx} />}
            title={label}
            p={p}
          />
          <CardProject projectKey={pinnedProject(node, depth, ctx)} ctx={ctx} />
          <CardBranch worktree={worktree} badge={badge} fallback={ws.branch} p={p} />
          <CardLine icon="Folder" p={p}>{ws.directory}</CardLine>
          {ws.additions !== null && ws.deletions !== null ? <CardDiff additions={ws.additions} deletions={ws.deletions} p={p} /> : null}
          <CardTerminals workspaceKey={node.key} ctx={ctx} />
        </>
      )}
      ctx={ctx}
    >
      {(hovered) => {
        const actions = hovered && !archive.confirming && !rename.editing;
        const title = (
          <Text
            numberOfLines={1}
            style={{
              ...titleStyle(ctx, hovered || active, active),
              // An empty workspace is a place, not a session: it reads quieter than the rows around it.
              ...(rootAgent || hovered || active ? null : { color: p.muted, fontStyle: "italic" as const }),
            }}
          >
            {label}
          </Text>
        );
        const pins = actions ? null : <PinMark global={rowPinned} level={ctx.isLevelPinned(node.key)} ctx={ctx} />;
        const status = (
          <>
            {actions ? (
              <View style={{ flexDirection: "row", gap: 2 }}>
                <HoverActions items={buildMenuItems()} unpin={rowPinned ? togglePin : undefined} ctx={ctx} />
                {buckets.includes("needs_input") ? <StatusMark bucket="needs_input" p={p} /> : null}
              </View>
            ) : (
              marks.map((b) => <StatusMark key={b} bucket={b} p={p} />)
            )}
            <RowCapsule node={node} open={open} summary={summary} running={runningBadge} ctx={ctx} />
          </>
        );
        const layout = settings.rowLayout;
        const iconBadge = worktree && badge && showIconBadge ? <WorktreeMark info={worktree} spec={badge} p={p} /> : null;
        // The branch the row actually works on, from the git scan of its checkout, else from the
        // workspace record.
        const branch = worktree?.branch ?? ws.branch ?? null;
        const branchLine = branch ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}>
            <View style={{ flexShrink: 0 }}>
              <Icon name="GitBranch" size={12} color={p.muted} />
            </View>
            <Text numberOfLines={1} style={{ flexShrink: 1, color: p.muted, fontSize: 11 }}>
              {branch}
            </Text>
          </View>
        ) : null;
        // A badge says more than the branch alone (a linked worktree, a detached head). It stays quiet
        // on a main checkout sitting on its default branch, so the plain line takes over there.
        const branchText = worktree && badge && showFullBadge ? <WorktreeBranchText info={worktree} spec={badge} p={p} /> : branchLine;
        const hasDiff = ws.additions !== null && ws.deletions !== null;
        let body: ReactNode;
        if (layout === "single") {
          body = (
            <>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                {title}
                <FlatProjectChip projectKey={ctx.workspaceProject.get(node.key)} depth={depth} ctx={ctx} />
                <PinnedProjectChip node={node} depth={depth} ctx={ctx} />
                {branchText}
                <FolderChip directory={ws.directory} ctx={ctx} />
                {pins}
                {iconBadge}
                <TerminalChips workspaceKey={node.key} ctx={ctx} />
                {ws.additions !== null && ws.deletions !== null ? <DiffCount additions={ws.additions} deletions={ws.deletions} ctx={ctx} /> : null}
                <HostChip hostId={reference.hostId} ctx={ctx} />
                {status}
              </View>
              {worktree && badge && showFullBadge ? <WorktreeBadge info={worktree} spec={badge} p={p} /> : null}
            </>
          );
        } else {
          // Minimal: title, pins and status only; the rest is in the card. Two lines: a quiet second
          // line, only when the row has something for it.
          const project = pinnedProject(node, depth, ctx);
          // Project, branch and folder on the left of the second line; the host closes it on the right.
          const folder = <FolderChip directory={ws.directory} ctx={ctx} />;
          const host = <HostChip hostId={reference.hostId} ctx={ctx} />;
          const sub =
            layout === "two-line" && (project || branch || ws.directory || ctx.hostLabel(reference.hostId) || hasDiff || hasTerminalChips(node.key, ctx)) ? (
              <SubLine
                left={<>{layout === "two-line" ? <FlatProjectChip projectKey={ctx.workspaceProject.get(node.key)} depth={depth} ctx={ctx} /> : null}{project ? <ForeignProjectChip projectKey={project} ctx={ctx} /> : null}{branchText}{folder}</>}
                right={
                  <>
                    <TerminalChips workspaceKey={node.key} height={SUB_LINE} ctx={ctx} />
                    {ws.additions !== null && ws.deletions !== null ? (
                      <DiffCount additions={ws.additions} deletions={ws.deletions} short lineHeight={SUB_LINE} ctx={ctx} />
                    ) : null}
                    {host}
                  </>
                }
              />
            ) : null;
          body = (
            <>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                {title}
                {layout === "two-line" ? null : (
                  <FlatProjectChip projectKey={ctx.workspaceProject.get(node.key)} depth={depth} ctx={ctx} />
                )}
                {pins}
                {/* "Same checkout as above" is one small icon: it stays beside the title like the pins. */}
                {layout === "two-line" ? iconBadge : null}
                {status}
              </View>
              {sub}
            </>
          );
        }
        return (
          <>
            {badgeMode !== "hidden" && !active && worktree && badge?.tone === "linked" ? <WorktreeBar info={worktree} lane={lane} p={p} /> : null}
            {/* The harness's logo always: the capsule folds and opens the row. */}
            {rootAgent && root?.provider ? (
                  <ProviderMark provider={root.provider} p={ctx.p} />
                ) : (
                  <Glyph name="FolderGit2" ctx={ctx} />
                )}
            <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
              {body}
              <BranchesBelow branches={ctx.branchesBelow(node.key)} open={open} ctx={ctx} />
            </View>
          </>
        );
      }}
    </Row>
    </>
  );
});

export const AgentRow = memo(function AgentRow({
  node,
  depth,
  open,
  away,
  lane,
  runningBadge,
  ctx,
}: {
  node: Extract<TreeNode, { kind: "agent" }>;
  depth: number;
  open: boolean;
  /** The agent's workspace when it differs from its parent's; shown under the title. */
  away: string | null;
  /** Null with no badge. When it joins the row above, the badge shrinks to its icon on the title line. */
  lane: Lane | null;
  runningBadge: RunningBadge | null;
  ctx: Ctx;
}) {
  const reference = ctx.agentRefs.get(node.key);
  const pinned = ctx.isTopPinned(node.key);
  const agent = useAgent(reference ?? node.key, (a) => ({
    label: a.title ?? a.provider,
    title: a.title,
    provider: a.provider,
    status: a.status,
    requiresAttention: a.requiresAttention,
    attentionReason: a.attentionReason,
    parentAgent: a.parentAgent?.key ?? null,
    cwd: a.cwd,
  }));
  const active = ctx.view.active.agent?.key === node.key;
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const { t: te } = useTranslation(extText);
  const summary = useKeyed(ctx.descendantSummary, node.key);
  const hasActiveDescendants = summary?.hasActiveDescendants ?? false;
  const below: Bucket = !open ? (summary?.urgentBelow ?? "done") : "done";
  const target: ArchiveTarget | null = useMemo(
    () => (reference ? { kind: "agent", ref: reference, emptied: NO_EMPTIED } : null),
    [reference],
  );
  const rename = useAgentRename(reference ?? null, agent?.title ?? null);
  const togglePin = () => {
    if (reference) ctx.setTopPinned([reference.key], !pinned);
  };
  const archive = useArchive(target);
  const canArchive = agent ? !isAgentTurnActive(agent.status) && !hasActiveDescendants : false;
  const rowSelected = ctx.isSelected(node.key);
  const setRowDescriptor = ctx.setRowDescriptor;
  const agentWsKey = ctx.agentWorkspace.get(node.key);
  const agentWsRef = agentWsKey ? (ctx.workspaceRefs.get(agentWsKey) ?? null) : null;
  // A row that owns a workspace other than its parent's shows that workspace's terminals and diff.
  const ownWorkspace = away && node.ownsWorkspace ? away : null;
  const ownDiff = useDiffStat(ownWorkspace, node.key, ctx);
  useEffect(() => {
    if (!agent || !reference) {
      setRowDescriptor(node.key, null);
      return;
    }
    setRowDescriptor(node.key, {
      key: node.key,
      kind: "agent",
      label: agent.label,
      workspaceRef: node.ownsWorkspace ? agentWsRef : null,
      agentRef: reference,
      pinned,
      canArchive,
      worktree: false,
      hasChanges: false,
      archiveTarget: target,
      activeTurn: isAgentTurnActive(agent.status),
      copyRefId: reference.id,
    });
  }, [
    setRowDescriptor,
    node.key,
    node.ownsWorkspace,
    agent?.label,
    agent?.status,
    pinned,
    reference,
    agentWsRef,
    canArchive,
    target,
  ]);
  useEffect(() => () => setRowDescriptor(node.key, null), [setRowDescriptor, node.key]);
  if (!agent || !reference) return null;
  const { p, g, settings } = ctx;
  const totalChildren = summary?.totalCount ?? 0;
  const worktree = ctx.worktrees.get(worktreeKey(reference.hostId, agent.cwd)) ?? null;
  const badge = worktreeBadge(worktree);
  const showBadge = !lane?.joinAbove;
  const badgeMode = settings.worktreeBadgeMode;
  const showFullBadge = badgeMode === "full" && showBadge;
  const showIconBadge = badgeMode === "icon" || (badgeMode === "full" && !showBadge);
  const modal = target ? (
    <ArchiveModal
      state={archive}
      title={agent.label}
      target={target}
      descendants={totalChildren}
      danger={false}
      p={p}
    />
  ) : null;

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "select",
        label: rowSelected ? te("deselectItem") : te("selectItem"),
        icon: rowSelected ? "Square" : "CheckSquare",
        onPress: () => ctx.toggleSelectRow(node.key, true),
      },
      // One pin. In a flat list the level pin is the top pin and is also the hover button, so this
      // item would only repeat it; grouped, the two are different scopes and both stay.
      ...(ctx.settings.projectGrouping === "flat"
        ? []
        : [
            {
              id: "pin",
              label: pinned ? te("unpin") : te("pin"),
              icon: pinned ? "PinOff" : "Pin",
              separatorBefore: true,
              onPress: togglePin,
            } as ContextMenuItem,
          ]),
      levelPinItem(node.key, ctx, te),
    ];
    const unread = ctx.unreadUnder(node.key);
    if (unread.length > 0) {
      items.push({
        id: "mark-read",
        label: unread.length === 1 ? t("markRead") : t("markReadBelow", { n: unread.length }),
        icon: "CheckCheck",
        onPress: () => ctx.markRead(unread),
      });
    }
    items.push({
      id: "rename",
      label: t("rename"),
      icon: "Pencil",
      disabled: !rename.available,
      disabledReason: rename.available ? undefined : t("renameOtherHost"),
      onPress: rename.begin,
    });
    if (totalChildren > 0) {
      items.push({
        id: "toggle-children",
        label: open ? te("collapseChildren", { n: totalChildren }) : te("expandChildren", { n: totalChildren }),
        icon: open ? "ChevronUp" : "ChevronDown",
        onPress: () => ctx.toggleNode(node.key, true),
      });
    }
    items.push(
      {
        id: "copy-path",
        label: te("copyPath"),
        icon: "Folder",
        separatorBefore: items.length > 0,
        onPress: () => {
          copyText(agent.cwd).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "copy-ref",
        label: te("copyRef"),
        icon: "Copy",
        onPress: () => {
          copyText(`${agent.label} (${reference.id})`)
            .then(() => toast.show(te("copiedRef")))
            .catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "archive",
        label: t("archive"),
        icon: "Archive",
        separatorBefore: true,
        disabled: !canArchive,
        disabledReason: !canArchive ? te("archiveBlocked") : undefined,
        danger: true,
        onPress: archive.begin,
      },
    );
    return items;
  };

  return (
    <>
    {modal}
    <RenameModal state={rename} p={p} />
    <Row
      depth={depth}
      active={active}
      selected={rowSelected}
      onToggleSelect={() => ctx.toggleSelectRow(node.key)}
      label={t("openAgentRow", { name: agent.label })}
      onPress={(e) => {
        if (ctx.handleRowSelect(node.key, readSelectionModifiers(e))) {
          ctx.view.navigation.openAgent(reference);
        }
      }}
      onLongPress={() =>
        rowSelected && ctx.selectedCount > 0
          ? ctx.openBatchContextMenu(16, 16)
          : ctx.openContextMenu(agent.label, 16, 16, buildMenuItems())
      }
      onContextMenu={(x, y) =>
        rowSelected && ctx.selectedCount > 0
          ? ctx.openBatchContextMenu(x, y)
          : ctx.openContextMenu(agent.label, x, y, buildMenuItems())
      }
      card={() => (
        <>
          <CardTitle mark={<ProviderMark provider={agent.provider} p={p} />} title={agent.label} p={p} />
          <CardProject projectKey={pinnedProject(node, depth, ctx) ?? node.foreignProject} ctx={ctx} />
          <CardBranch worktree={worktree} badge={badge} p={p} />
          <CardLine icon="Folder" p={p}>{agent.cwd}</CardLine>
          {ownDiff ? <CardDiff additions={ownDiff.additions} deletions={ownDiff.deletions} p={p} /> : null}
          <CardTerminals workspaceKey={ownWorkspace} ctx={ctx} />
        </>
      )}
      ctx={ctx}
    >
      {(hovered) => {
        const actions = hovered && !archive.confirming && !rename.editing;
        const title = (
          <Text numberOfLines={1} style={titleStyle(ctx, hovered || active, active)}>
            {agent.label}
          </Text>
        );
        const pins = actions ? null : <PinMark global={pinned} level={ctx.isLevelPinned(node.key)} ctx={ctx} />;
        const status = (
          <>
            {actions ? (
              <View style={{ flexDirection: "row", gap: 2 }}>
                <HoverActions items={buildMenuItems()} unpin={pinned ? togglePin : undefined} ctx={ctx} />
              </View>
            ) : (
              <StatusMark bucket={mostUrgent(agentBucket(agent, ctx.hasPendingPermission(reference)), below)} p={p} />
            )}
            <RowCapsule node={node} open={open} summary={summary} running={runningBadge} ctx={ctx} />
          </>
        );
        const layout = settings.rowLayout;
        const iconBadge = worktree && badge && showIconBadge ? <WorktreeMark info={worktree} spec={badge} p={p} /> : null;
        // An agent row knows the checkout it runs in, so its branch comes from the same git scan.
        const branch = worktree?.branch ?? null;
        const branchLine = branch ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}>
            <View style={{ flexShrink: 0 }}>
              <Icon name="GitBranch" size={12} color={p.muted} />
            </View>
            <Text numberOfLines={1} style={{ flexShrink: 1, color: p.muted, fontSize: 11 }}>
              {branch}
            </Text>
          </View>
        ) : null;
        const branchText = worktree && badge && showFullBadge ? <WorktreeBranchText info={worktree} spec={badge} p={p} /> : branchLine;
        // Hidden only where the flat chip already names the row's own project (top level); a nested row
        // keeps it, because that is where "this agent runs in another project" only shows up.
        const flatNamesProject = ctx.settings.projectGrouping === "flat" && depth === 0;
        const foreign =
          node.foreignProject && !flatNamesProject ? (
            <ForeignProjectChip projectKey={node.foreignProject} ctx={ctx} />
          ) : null;
        let body: ReactNode;
        if (layout === "single") {
          body = (
            <>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                {title}
                <FlatProjectChip projectKey={agentWsKey ? ctx.workspaceProject.get(agentWsKey) : null} depth={depth} ctx={ctx} />
                <PinnedProjectChip node={node} depth={depth} ctx={ctx} />
                {branchText}
                <FolderChip directory={agent?.cwd ?? null} ctx={ctx} />
                {iconBadge}
                {pins}
                {/* Centred in the title's line box, like `PinnedProjectChip` and `WorktreeMark`: this row is
                    `alignItems: "flex-start"`, so a bare 11px text would sit above the title's glyphs. */}
                {foreign ? (
                  <View style={{ height: g.titleLine, justifyContent: "center", flexShrink: 1, minWidth: 0 }}>{foreign}</View>
                ) : null}
                {ownWorkspace ? <TerminalChips workspaceKey={ownWorkspace} ctx={ctx} /> : null}
                {ownDiff ? <DiffCount additions={ownDiff.additions} deletions={ownDiff.deletions} ctx={ctx} /> : null}
                <HostChip hostId={reference.hostId} ctx={ctx} />
                {status}
              </View>
              {worktree && badge && showFullBadge ? <WorktreeBadge info={worktree} spec={badge} p={p} /> : null}
            </>
          );
        } else {
          const project = pinnedProject(node, depth, ctx);
          const terminals = ownWorkspace && hasTerminalChips(ownWorkspace, ctx);
          // The agent's own working folder; the branch comes from the checkout it runs in.
          const folder = <FolderChip directory={agent?.cwd ?? null} ctx={ctx} />;
          const host = <HostChip hostId={reference.hostId} ctx={ctx} />;
          const sub =
            layout === "two-line" && (project || branchText || foreign || ownDiff || terminals || agent?.cwd || ctx.hostLabel(reference.hostId)) ? (
              <SubLine
                left={<>{layout === "two-line" ? <FlatProjectChip projectKey={agentWsKey ? ctx.workspaceProject.get(agentWsKey) : null} depth={depth} ctx={ctx} /> : null}{project ? <ForeignProjectChip projectKey={project} ctx={ctx} /> : null}{foreign}{branchText}{folder}</>}
                right={
                  <>
                    {ownWorkspace ? <TerminalChips workspaceKey={ownWorkspace} height={SUB_LINE} ctx={ctx} /> : null}
                    {ownDiff ? <DiffCount additions={ownDiff.additions} deletions={ownDiff.deletions} short lineHeight={SUB_LINE} ctx={ctx} /> : null}
                    {host}
                  </>
                }
              />
            ) : null;
          body = (
            <>
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                {title}
                {layout === "two-line" ? null : (
                  <FlatProjectChip projectKey={agentWsKey ? ctx.workspaceProject.get(agentWsKey) : null} depth={depth} ctx={ctx} />
                )}
                {layout === "two-line" ? iconBadge : null}
                {pins}
                {status}
              </View>
              {sub}
            </>
          );
        }
        return (
          <>
            {badgeMode !== "hidden" && !active && worktree && badge?.tone === "linked" ? <WorktreeBar info={worktree} lane={lane} p={p} /> : null}
            <ProviderMark provider={agent.provider} p={ctx.p} />
            <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
              {body}
              <BranchesBelow branches={ctx.branchesBelow(node.key)} open={open} ctx={ctx} />
            </View>
          </>
        );
      }}
    </Row>
    </>
  );
});

// ── Running background work and provider sub-agents ────────────────────

/**
 * Under a parent row: the branches its nested sessions work on, e.g. "● feat/x 5 · ● main 3 · +2".
 * The count of sessions is the capsule's; this line only says where they work, the two busiest
 * branches first and how many more. Shown only while the row is collapsed: expanded, the nested
 * rows show their own badges and color bars.
 */
export function BranchesBelow({ branches, open, ctx }: { branches: readonly BranchBelow[] | null; open: boolean; ctx: Ctx }) {
  const { t } = useTranslation(sidebarText);
  if (!branches || branches.length === 0) return null;
  if (open) return null;
  const { p } = ctx;
  const list = branches.map((b) => `${b.label} ${b.count}`).join(", ");
  const { shown, more } = shownBranches(branches);
  return (
    <View
      accessible
      accessibilityLabel={t("branchesBelow", { list })}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0 }}
    >
      <View style={{ flexShrink: 0 }}>
        <Icon name="CornerDownRight" size={12} color={p.muted} />
      </View>
      <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: 12, color: p.muted }}>
        {shown.map((b, i) => {
          const color = b.worktreePath ? worktreeColor(p, b.worktreePath) : p.muted;
          return (
            <Text key={`${b.worktreePath ?? ""}|${b.label}`}>
              {i > 0 ? " · " : ""}
              <Text style={{ color }}>● {b.label}</Text>
              <Text style={{ fontVariant: ["tabular-nums"] }}> {b.count}</Text>
            </Text>
          );
        })}
        {more > 0 ? ` · +${more}` : null}
      </Text>
    </View>
  );
}

/** A workspace's diff against its base, e.g. "+12 -3"; null when Paseo has none. */
function useDiffStat(workspaceKey: string | null, fallbackKey: string, ctx: Ctx): { additions: number; deletions: number } | null {
  const reference = workspaceKey ? ctx.workspaceRefs.get(workspaceKey) : undefined;
  const diff = useWorkspace(reference ?? workspaceKey ?? fallbackKey, (w) => ({
    additions: w.diffStat?.additions ?? null,
    deletions: w.diffStat?.deletions ?? null,
  }));
  if (!workspaceKey || !diff || diff.additions === null || diff.deletions === null) return null;
  return { additions: diff.additions, deletions: diff.deletions };
}

/** "+12 -3", kept whole: it never wraps or gives way to the text beside it. `short` cuts each count to four characters. */
export function DiffCount({
  additions,
  deletions,
  short = false,
  lineHeight,
  ctx,
}: {
  additions: number;
  deletions: number;
  short?: boolean;
  lineHeight?: number;
  ctx: Ctx;
}) {
  const n = short ? shortCount : String;
  return (
    <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: 11, lineHeight: lineHeight ?? ctx.g.titleLine, fontVariant: ["tabular-nums"] }}>
      <Text style={{ color: ctx.p.success }}>+{n(additions)}</Text>
      <Text style={{ color: ctx.p.danger }}> -{n(deletions)}</Text>
    </Text>
  );
}

type GitWorktree = Extract<WorktreeInfo, { kind: "git" }>;

/** The card's branch line: the worktree badge's branch in its color, else Paseo's branch. */
function CardBranch({ worktree, badge, fallback, p }: { worktree: GitWorktree | null; badge: WorktreeBadgeSpec | null; fallback?: string | null; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  if (worktree && badge) {
    const linked = badge.tone === "linked";
    return (
      <CardLine icon={linked ? "FolderGit2" : "GitBranch"} color={linked ? worktreeColor(p, worktree.worktreePath) : undefined} p={p}>
        {badge.detached ? t("worktreeDetached", { head: badge.label }) : badge.label}
      </CardLine>
    );
  }
  return fallback ? <CardLine icon="GitBranch" p={p}>{fallback}</CardLine> : null;
}

/** The card's project line, for rows that name a project: pinned rows and sessions in another project. */
function CardProject({ projectKey, ctx }: { projectKey: string | null | undefined; ctx: Ctx }) {
  const reference = projectKey ? ctx.projectRefs.get(projectKey) : undefined;
  return reference ? <CardLine icon="Box" p={ctx.p}><ProjectName reference={reference} /></CardLine> : null;
}

/** The card's terminal and script counts. */
function CardTerminals({ workspaceKey, ctx }: { workspaceKey: string | null; ctx: Ctx }) {
  if (!workspaceKey || !hasTerminalChips(workspaceKey, ctx)) return null;
  return (
    <View style={{ flexDirection: "row", gap: 10, paddingLeft: 2 }}>
      <TerminalChips workspaceKey={workspaceKey} height={17} ctx={ctx} />
    </View>
  );
}

/** How many agents run in a workspace; the row takes the agent's name only when it is the only one. */
function agentsIn(ctx: Ctx, workspace: string): number {
  let n = 0;
  for (const w of ctx.agentWorkspace.values()) if (w === workspace) n++;
  return n;
}
