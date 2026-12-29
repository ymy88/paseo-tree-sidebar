// Paseo 0.23+ lists an agent's provider sub-agents; older apps have no `providerSubagents` handle.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import type { AgentRef } from "@getpaseo/plugin/client";
import ts from "typescript";
import { seedSubagents, type ProviderSubagent, type SubagentIndex } from "../shared/running-items.ts";

const ref = { key: "one/p", hostId: "one", id: "p" } as unknown as AgentRef;

async function seedFrom(handle: object) {
  let index: SubagentIndex = new Map();
  const js = ts.transpileModule(readFileSync("client/running-items.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const loaded = {} as typeof import("../client/running-items.ts");
  const modules: Record<string, object> = {
    react: { useEffect: (effect: () => void) => effect() },
    "@getpaseo/plugin/client": { getPaseoClient: () => ({ agents: { ref: () => handle } }) },
    "../shared/running-items": {},
  };
  runInNewContext(js, { exports: loaded, require: (name: string) => modules[name], Map });
  const seed = (_: AgentRef, list: readonly ProviderSubagent[]) => { index = seedSubagents(index, "p", list); };
  loaded.useSeedSubagents(ref, { seed } as never, true);
  await new Promise((resolve) => setImmediate(resolve));
  return index;
}

test("seeds a row from the sub-agents Paseo 0.23 lists", async () => {
  const running = { id: "a", parentAgentId: "p", status: "running" };
  // `seed` runs inside a React state update, so a wrong shape there takes the whole sidebar down.
  const index = await seedFrom({ providerSubagents: { list: async () => ({ subagents: [running] }) } });
  assert.deepEqual([...(index.get("p")?.keys() ?? [])], ["a"]);
});

test("an app without the list leaves the row unseeded", async () => {
  assert.equal((await seedFrom({})).size, 0);
});
