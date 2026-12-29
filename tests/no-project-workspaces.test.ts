// Paseo 0.22+ reports `project: null` for a workspace that belongs to no project.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { visibleProjectBlocks } from "../client/sidebar-visibility.ts";
import { buildTree, noProjectHostId, workspaceProjectKey } from "../shared/tree.ts";

const workspace = (hostId: string, project: string | null) =>
  ({ hostId, project: project && { key: project, hostId, id: project } }) as unknown as PluginWorkspaceSnapshot;

test("a workspace without a project is keyed by its host instead of throwing", () => {
  assert.equal(workspaceProjectKey(workspace("srv_a", "proj")), "proj");
  const key = workspaceProjectKey(workspace("srv_a", null));
  assert.equal(noProjectHostId(key), "srv_a");
  assert.notEqual(key, workspaceProjectKey(workspace("srv_b", null)));
  assert.equal(noProjectHostId("proj"), null);
});

test("its sessions stay in the sidebar, in a block of their own", () => {
  const orphan = workspaceProjectKey(workspace("srv_a", null));
  const tree = buildTree({
    workspaces: ["w1", "w2"],
    agents: ["a1", "a2"],
    workspaceProject: new Map([["w1", "proj"], ["w2", orphan]]),
    workspaceParentAgent: new Map(),
    agentWorkspace: new Map([["a1", "w1"], ["a2", "w2"]]),
    agentParent: new Map(),
  });
  const shown = visibleProjectBlocks(tree, new Map([["proj", { hostId: "srv_a", id: "proj" }]]), new Set());
  assert.deepEqual(shown.map((b) => [b.projectKey, b.roots.map((r) => r.key)]), [["proj", ["w1"]], [orphan, ["w2"]]]);
});

test("a real project the app no longer lists is still left out", () => {
  assert.deepEqual(visibleProjectBlocks([{ projectKey: "gone" }], new Map(), new Set()), []);
});
