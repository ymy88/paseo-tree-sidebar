import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectTree } from "../shared/tree.ts";
import { computeWorkspaceRowStatus, type AgentStatusEntry } from "../shared/sidebar-perf.ts";

const blocks: ProjectTree[] = [
  {
    projectKey: "p",
    roots: [
      {
        kind: "workspace",
        key: "ws",
        agentKey: "a",
        tabs: ["b", "c", "d"],
        children: [{ kind: "agent", key: "child", ownsWorkspace: false, children: [] }],
      },
      { kind: "workspace", key: "empty", agentKey: null, children: [] },
    ],
  },
];

const status = (bucket: AgentStatusEntry["bucket"], activeTurn = false): AgentStatusEntry => ({ bucket, activeTurn });

test("a workspace row shows each state any of its root agents is in, most urgent first", () => {
  const rows = computeWorkspaceRowStatus(
    blocks,
    new Map([
      ["a", status("done")],
      ["b", status("attention")],
      ["c", status("running", true)],
      ["d", status("needs_input")],
      // A sub-agent with a row of its own does not count for the workspace row.
      ["child", status("failed")],
    ]),
  );
  assert.deepEqual(rows.get("ws"), { buckets: ["needs_input", "running", "attention"], activeTurn: true });
  assert.equal(rows.has("empty"), false);
});

test("a quiet workspace row has no urgent state", () => {
  const rows = computeWorkspaceRowStatus(blocks, new Map([["a", status("done")]]));
  assert.deepEqual(rows.get("ws"), { buckets: [], activeTurn: false });
});
