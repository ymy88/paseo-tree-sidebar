import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { shareUnchanged } from "../shared/sidebar-perf";

/**
 * A map that rows read one key of. The sidebar hands it a new map on every status change; rows
 * subscribe to their own key, so a change re-renders the rows whose value changed instead of every
 * row through the shared context. Pair with `shareUnchanged` so unchanged values keep their object.
 */
export interface KeyedStore<V> {
  get(key: string): V | undefined;
  subscribe(listener: () => void): () => void;
}

/** A value that rows read without the shared context changing: the store object always stays the same. */
export interface ValueStore<T> {
  get(): T;
  subscribe(listener: () => void): () => void;
}

export function useValueStore<T>(value: T): ValueStore<T> {
  const ref = useRef<{ value: T; listeners: Set<() => void>; store: ValueStore<T> } | null>(null);
  if (ref.current === null) {
    const state = { value, listeners: new Set<() => void>(), store: null as unknown as ValueStore<T> };
    state.store = {
      get: () => state.value,
      subscribe: (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
    };
    ref.current = state;
  }
  const state = ref.current;
  // Rows rendered in this pass read the new value; the rest hear about it after commit.
  state.value = value;
  useEffect(() => {
    for (const listener of [...state.listeners]) listener();
  }, [value, state]);
  return state.store;
}

export function useKeyedStore<V>(map: ReadonlyMap<string, V>): KeyedStore<V> {
  const store = useValueStore(map);
  return useMemo(() => ({ get: (key) => store.get().get(key), subscribe: store.subscribe }), [store]);
}

/** A keyed store whose unchanged values (by `same`) keep their object, so their rows do not re-render. */
export function useSharedStore<V>(map: ReadonlyMap<string, V>, same: (a: V, b: V) => boolean): KeyedStore<V> {
  const shared = useRef(map);
  shared.current = shareUnchanged(shared.current, map, same);
  return useKeyedStore(shared.current);
}

export function useKeyed<V>(store: KeyedStore<V>, key: string): V | undefined {
  const get = () => store.get(key);
  return useSyncExternalStore(store.subscribe, get, get);
}
