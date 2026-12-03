import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectTree } from "../shared/tree.ts";
import { indexNodes, unreadAgentsIn } from "../shared/mark-read.ts";

const blocks: ProjectTree[] = [
  {
    projectKey: "p",
    roots: [
      {
        kind: "workspace",
        key: "ws",
        agentKey: "root",
        children: [
          { kind: "agent", key: "a", ownsWorkspace: true, children: [{ kind: "agent", key: "b", ownsWorkspace: false, children: [] }] },
          { kind: "workspace", key: "ws-empty", agentKey: null, children: [] },
        ],
      },
    ],
  },
];

test("collects the row's own agent and unread agents below it, once each", () => {
  const unread = new Set(["root", "b"]);
  assert.deepEqual(unreadAgentsIn(blocks[0]!.roots, unread), ["root", "b"]);
  const a = indexNodes(blocks).get("a")!;
  assert.deepEqual(unreadAgentsIn([a], unread), ["b"]);
  assert.deepEqual(unreadAgentsIn([a, a], unread), ["b"]);
  assert.deepEqual(unreadAgentsIn(blocks[0]!.roots, new Set()), []);
});

test("a workspace row covers its tabs: the workspace's other root agents", () => {
  const roots: ProjectTree["roots"] = [{ kind: "workspace", key: "ws", agentKey: "first", tabs: ["tab"], children: [] }];
  assert.deepEqual(unreadAgentsIn(roots, new Set(["tab"])), ["tab"]);
});
