import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getPaseoClient, useHosts, type AgentRef } from "@getpaseo/plugin/client";
import {
  applySubagentUpdate,
  clearFailed,
  seedSubagents,
  type BackgroundWorkItem,
  type ProviderSubagent,
  type ProviderSubagentUpdate,
  type SubagentIndex,
} from "../shared/running-items";

const EMPTY: SubagentIndex = new Map();
const NO_WORK: readonly BackgroundWorkItem[] = [];

/** A host can disconnect or be removed between the render that saw it online and the effect that subscribes to it. */
function isHostUnavailable(error: unknown): boolean {
  return /^(?:Error: )?(?:Paseo host is disconnected|Unknown Paseo host):/.test(String(error));
}

export interface ProviderSubagents {
  /** Host id → sub-agent index, as of the last render. */
  readonly byHost: ReadonlyMap<string, SubagentIndex>;
  /** The latest sub-agents of one agent; unchanged agents keep the same map. */
  forAgent(ref: AgentRef): ReadonlyMap<string, ProviderSubagent> | undefined;
  /** Called after any agent's sub-agents change, for rows that read `forAgent` (see `useAgentSubagents`). */
  subscribe(listener: () => void): () => void;
  /** Forgets a parent's failed sub-agents; called when the user opens the parent. */
  acknowledge(ref: AgentRef): void;
  seed(ref: AgentRef, list: readonly ProviderSubagent[]): void;
}

/**
 * Provider sub-agents per host, from `agent.provider_subagents.update` events. Sub-agents started
 * before the subscription appear at their next update; `useSeedSubagents` fills that gap on apps
 * that can list them (Paseo 0.23+).
 */
export function useProviderSubagents(enabled: boolean): ProviderSubagents {
  const hosts = useHosts();
  const onlineHosts = JSON.stringify(hosts.filter((host) => host.status === "online").map((host) => host.serverId).sort());
  const [byHost, setByHost] = useState<ReadonlyMap<string, SubagentIndex>>(new Map());
  // The object handed to rows stays the same across updates, so an update re-renders only the rows
  // whose agent's sub-agents changed (they subscribe), not every row through the sidebar context.
  const latest = useRef(byHost);
  latest.current = byHost;
  const listeners = useRef(new Set<() => void>());
  useEffect(() => {
    for (const listener of [...listeners.current]) listener();
  }, [byHost]);

  useEffect(() => {
    setByHost(new Map());
    if (!enabled) return;
    const lifetime = new AbortController();
    for (const hostId of JSON.parse(onlineHosts) as string[]) {
      try {
        const subscription = getPaseoClient(hostId).observeEvents(["agent.provider_subagents.update"], { signal: lifetime.signal });
        lifetime.signal.addEventListener("abort", () => void subscription.release().catch(() => {}), { once: true });
        subscription.subscribe({
          snapshot() {},
          update(message) {
            if (lifetime.signal.aborted || message.type !== "agent.provider_subagents.update") return;
            const update = message.payload as ProviderSubagentUpdate;
            if (update.kind === "timeline") return;
            setByHost((current) => {
              const index = current.get(hostId) ?? EMPTY;
              const next = applySubagentUpdate(index, update);
              if (next === index) return current;
              const result = new Map(current);
              result.set(hostId, next);
              return result;
            });
          },
          error() {},
        });
      } catch (error) {
        // Subscribed again once the host is back online.
        if (!isHostUnavailable(error)) throw error;
      }
    }
    return () => lifetime.abort();
  }, [onlineHosts, enabled]);

  const change = useCallback(
    (ref: AgentRef, fn: (index: SubagentIndex) => SubagentIndex) =>
      setByHost((current) => {
        const index = current.get(ref.hostId) ?? EMPTY;
        const next = fn(index);
        if (next === index) return current;
        const result = new Map(current);
        result.set(ref.hostId, next);
        return result;
      }),
    [],
  );

  const forAgent = useCallback((ref: AgentRef) => latest.current.get(ref.hostId)?.get(ref.id), []);
  const subscribe = useCallback((listener: () => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);
  const acknowledge = useCallback(
    (ref: AgentRef) => change(ref, (index) => clearFailed(index, ref.id)),
    [change],
  );
  const seed = useCallback(
    (ref: AgentRef, list: readonly ProviderSubagent[]) => change(ref, (index) => seedSubagents(index, ref.id, list)),
    [change],
  );

  return useMemo(
    () => ({
      get byHost() {
        return latest.current;
      },
      forAgent,
      subscribe,
      acknowledge,
      seed,
    }),
    [forAgent, subscribe, acknowledge, seed],
  );
}

/** One agent's sub-agents, re-rendering the caller only when they change. */
export function useAgentSubagents(subagents: ProviderSubagents, ref: AgentRef | null): ReadonlyMap<string, ProviderSubagent> | undefined {
  const get = () => (ref ? subagents.forAgent(ref) : undefined);
  return useSyncExternalStore(subagents.subscribe, get, get);
}

/**
 * Seeds a row's sub-agents once when the app can list them, and only when the row is `busy`: asking
 * for every row sent one request per session each time the sidebar loaded.
 */
export function useSeedSubagents(ref: AgentRef | null, subagents: ProviderSubagents, enabled: boolean, busy: boolean): void {
  const key = ref?.key ?? null;
  const seeded = useRef<string | null>(null);
  useEffect(() => {
    // Turning the setting off drops what was seeded.
    if (!enabled) seeded.current = null;
    if (!enabled || !busy || !key || !ref || seeded.current === key) return;
    let alive = true;
    const seed = async () => {
      // Apps before Paseo 0.23 have no `providerSubagents`.
      const listed = await getPaseoClient(ref.hostId).agents.ref(ref.id).providerSubagents?.list();
      if (!alive) return;
      seeded.current = key;
      if (listed) subagents.seed(ref, listed.subagents);
    };
    seed().catch(() => {});
    return () => { alive = false; };
    // `subagents` changes on every update; seeding once per row is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, busy]);
}

/** The agent's live background work, subscribed only while its snapshot counts some. */
export function useBackgroundWork(ref: AgentRef | null, count: number, enabled: boolean): readonly BackgroundWorkItem[] {
  const [items, setItems] = useState<readonly BackgroundWorkItem[]>(NO_WORK);
  const live = enabled && ref !== null && count > 0;
  const hostId = ref?.hostId ?? null;
  const agentId = ref?.id ?? null;
  useEffect(() => {
    if (!live || !hostId || !agentId) {
      setItems(NO_WORK);
      return;
    }
    let alive = true;
    let unsubscribe: () => void;
    try {
      unsubscribe = getPaseoClient(hostId).agents.ref(agentId).backgroundWork.subscribe(
        (next) => { if (alive) setItems(next); },
        { onError: () => { if (alive) setItems(NO_WORK); } },
      );
    } catch (error) {
      if (!isHostUnavailable(error)) throw error;
      setItems(NO_WORK);
      return;
    }
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [live, hostId, agentId]);
  return live ? items : NO_WORK;
}

export async function stopBackgroundWork(ref: AgentRef, item: BackgroundWorkItem): Promise<void> {
  await getPaseoClient(ref.hostId).agents.ref(ref.id).backgroundWork.stop(item);
}
