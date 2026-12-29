// A host can disconnect between the host list the sidebar rendered with and the effect that
// subscribes to it; the app's client then throws at once. An error in an effect takes the sidebar down.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import type { AgentRef } from "@getpaseo/plugin/client";
import ts from "typescript";

function load(getPaseoClient: (hostId: string) => unknown) {
  const js = ts.transpileModule(readFileSync("client/running-items.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const loaded = {} as typeof import("../client/running-items.ts");
  const modules: Record<string, object> = {
    react: {
      useEffect: (effect: () => void) => void effect(),
      useRef: (current: unknown) => ({ current }),
      useState: (value: unknown) => [value, () => {}],
      useCallback: (fn: unknown) => fn,
      useMemo: (make: () => unknown) => make(),
    },
    "@getpaseo/plugin/client": {
      getPaseoClient,
      useHosts: () => ["gone", "here"].map((serverId) => ({ serverId, status: "online" })),
    },
    "../shared/running-items": {},
  };
  runInNewContext(js, { exports: loaded, require: (name: string) => modules[name], Map, Set, AbortController });
  return loaded;
}

const ref = { key: "gone/a", hostId: "gone", id: "a" } as unknown as AgentRef;
const offline = [new Error("Paseo host is disconnected: gone"), new Error("Unknown Paseo host: gone")];

test("a host that just disconnected is skipped and the others are still followed", () => {
  for (const error of offline) {
    const followed: string[] = [];
    const { useProviderSubagents } = load((hostId) => {
      if (hostId === "gone") throw error;
      return { observeEvents: () => ({ subscribe: () => followed.push(hostId), release: async () => {} }) };
    });
    useProviderSubagents(true);
    assert.deepEqual(followed, ["here"]);
  }
});

test("a row's background work does not throw when its host just disconnected", () => {
  for (const error of offline) {
    const { useBackgroundWork } = load(() => { throw error; });
    assert.equal(useBackgroundWork(ref, 1, true).length, 0);
  }
});

test("any other error is not hidden", () => {
  const broken = load(() => { throw new Error("boom"); });
  assert.throws(() => broken.useProviderSubagents(true), /boom/);
  assert.throws(() => broken.useBackgroundWork(ref, 1, true), /boom/);
});
