// Which session a workspace row opens when the row is pressed.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { openWorkspaceRow } from "../client/row-open.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const agentRef = (key: string) => ({ kind: "agent", key, hostId: "host-1", id: `id-${key}` }) as Any;
const workspaceRef = (key: string) => ({ kind: "workspace", key, hostId: "host-1", id: `id-${key}` }) as Any;

function recorder() {
  const calls: string[] = [];
  const navigation = {
    openAgent: (ref: Any) => calls.push(`agent:${ref.key}`),
    openWorkspace: (ref: Any) => calls.push(`workspace:${ref.key}`),
  };
  return { calls, navigation };
}

describe("openWorkspaceRow", () => {
  test("a workspace with a root agent opens that agent's session, not the last tab", () => {
    const { calls, navigation } = recorder();
    openWorkspaceRow(navigation, agentRef("ag-main"), workspaceRef("ws-1"));
    assert.deepEqual(calls, ["agent:ag-main"]);
  });

  test("an empty workspace opens the workspace itself", () => {
    const { calls, navigation } = recorder();
    openWorkspaceRow(navigation, null, workspaceRef("ws-1"));
    assert.deepEqual(calls, ["workspace:ws-1"]);
  });

  test("a row with no agent and no workspace opens nothing", () => {
    const { calls, navigation } = recorder();
    openWorkspaceRow(navigation, null, null);
    openWorkspaceRow(navigation, undefined, undefined);
    assert.deepEqual(calls, []);
  });
});
