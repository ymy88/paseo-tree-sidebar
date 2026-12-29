// A row's hover state must not depend on a single pointerleave: a re-render that moves the row's node
// in the DOM leaves the browser's hover on it and fires none, so the next move or press elsewhere ends it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadClient } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A hook runtime that re-renders on every state change and runs effects (with their cleanups). */
function createRuntime() {
  const slots: Any[] = [];
  let index = 0;
  let render = () => {};
  const sameDeps = (a: unknown[] | undefined, b: unknown[] | undefined) =>
    !!a && !!b && a.length === b.length && a.every((d, i) => Object.is(d, b[i]));
  const react = {
    useRef(init: unknown) {
      const i = index++;
      if (!(i in slots)) slots[i] = { current: init };
      return slots[i];
    },
    useState(init: unknown) {
      const i = index++;
      if (!(i in slots)) slots[i] = typeof init === "function" ? (init as () => unknown)() : init;
      const set = (next: unknown) => {
        const value = typeof next === "function" ? (next as (prev: unknown) => unknown)(slots[i]) : next;
        if (Object.is(value, slots[i])) return;
        slots[i] = value;
        render();
      };
      return [slots[i], set];
    },
    useCallback(fn: unknown, deps?: unknown[]) {
      const i = index++;
      if (slots[i] && sameDeps(slots[i].deps, deps)) return slots[i].fn;
      slots[i] = { fn, deps };
      return fn;
    },
    useEffect(fn: () => unknown, deps?: unknown[]) {
      const i = index++;
      if (slots[i] && sameDeps(slots[i].deps, deps)) return;
      slots[i]?.cleanup?.();
      slots[i] = { deps, cleanup: fn() };
    },
  };
  const api = { current: null as Any, renders: 0 };
  render = () => {
    index = 0;
    api.renders++;
    api.current = hook();
  };
  let hook: () => Any = () => null;
  return {
    react,
    api,
    mount(fn: () => Any) {
      hook = fn;
      render();
      return api;
    },
  };
}

function loadHook() {
  const listeners = new Map<string, Set<(event?: Any) => void>>();
  const globals = {
    addEventListener: (type: string, fn: (event?: Any) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (event?: Any) => void) => {
      listeners.get(type)?.delete(fn);
    },
  };
  const { react, api, mount } = createRuntime();
  const { useRowHover } = loadClient<Any>("client/tree/row-hover.ts", [], {
    react,
    globals,
  });
  const row = { id: "row" };
  const child = { id: "child" };
  const node = { contains: (other: unknown) => other === row || other === child };
  const fire = (type: string, event: Any) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
  };
  mount(() => useRowHover());
  api.current.ref.current = node;
  return { api, row, child, fire, listeners };
}

for (const type of ["pointermove", "pointerdown"]) {
  test(`a ${type} outside the row ends a hover whose pointerleave never came`, () => {
    const { api, row, child, fire } = loadHook();
    api.current.enter();
    fire(type, { target: child });
    fire(type, { target: row });
    assert.equal(api.current.hovered, true, "on the row or inside it the hover stays");
    fire(type, { target: { id: "composer" } });
    assert.equal(api.current.hovered, false);
  });
}

test("the outside listeners exist only while the pointer is on the row", () => {
  const { api, listeners } = loadHook();
  assert.equal(listeners.get("pointermove")?.size ?? 0, 0);
  api.current.enter();
  assert.equal(listeners.get("pointermove")?.size, 1);
  api.current.leave();
  assert.equal(listeners.get("pointermove")?.size ?? 0, 0);
});
