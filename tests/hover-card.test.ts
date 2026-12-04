// The row card's open state must not depend on a single pointerleave:
// - react-native-web's measureInWindow calls back from a timeout, so a close that lands first must win;
// - a re-render that moves the row's node in the DOM leaves the browser's hover on it and fires no
//   pointerleave, so the next move or press elsewhere must close the card.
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
  const timers = new Map<number, { at: number; fn: () => void }>();
  let now = 0;
  let seq = 0;
  const globals = {
    addEventListener: (type: string, fn: (event?: Any) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (event?: Any) => void) => {
      listeners.get(type)?.delete(fn);
    },
    setTimeout: (fn: () => void, ms = 0) => {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id: number) => void timers.delete(id),
  };
  const { react, api, mount } = createRuntime();
  const { useRowCard } = loadClient<Any>("client/tree/hover-card.tsx", [], {
    react,
    globals,
    modules: { "react-native": { Platform: { OS: "web" } } },
  });
  const row = { id: "row" };
  const child = { id: "child" };
  const node = {
    // react-native-web's measureInWindow calls back from a timeout.
    measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => globals.setTimeout(() => cb(10, 20, 300, 40), 0),
    contains: (other: unknown) => other === row || other === child,
  };
  /** Moves time on and runs every timer that is due; `once` runs only the first one. */
  const advance = (ms: number, once = false) => {
    now += ms;
    for (let ran = true; ran; ) {
      ran = false;
      for (const [id, timer] of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.fn();
        ran = true;
        if (once) return;
      }
    }
  };
  const fire = (type: string, event: Any) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
  };
  return { api, mount, useRowCard, row, child, node, advance, fire, listeners };
}

test("a close that lands before the deferred measure callback keeps the card closed", () => {
  const { api, mount, useRowCard, node, advance } = loadHook();
  mount(() => useRowCard(true));
  api.current.ref.current = node;
  api.current.open();
  advance(450, true); // the open delay fires and asks for the row's rect
  api.current.close(); // the pointer leaves before the rect comes back
  advance(0);
  assert.equal(api.current.anchor, null);
});

test("a move or press outside the row closes a card whose pointerleave never came", () => {
  const { api, mount, useRowCard, row, child, node, advance, fire } = loadHook();
  let outside = 0;
  mount(() => useRowCard(true, () => outside++));
  api.current.ref.current = node;
  api.current.open();
  advance(450);
  advance(0);
  assert.notEqual(api.current.anchor, null);
  fire("pointermove", { target: child });
  assert.notEqual(api.current.anchor, null, "a move inside the row keeps the card");
  assert.equal(outside, 0);
  fire("pointermove", { target: row });
  assert.notEqual(api.current.anchor, null, "a move on the row itself keeps the card");
  fire("pointerdown", { target: { id: "composer" } });
  assert.equal(api.current.anchor, null, "a press elsewhere closes the card");
  assert.equal(outside, 1, "the row is told to drop its hover state");
});

test("the outside listeners exist only while the pointer is on the row", () => {
  const { api, mount, useRowCard, node, advance, listeners } = loadHook();
  mount(() => useRowCard(true));
  api.current.ref.current = node;
  assert.equal(listeners.get("pointermove")?.size ?? 0, 0);
  api.current.open();
  assert.equal(listeners.get("pointermove")?.size, 1);
  api.current.close();
  assert.equal(listeners.get("pointermove")?.size ?? 0, 0);
  advance(450);
  assert.equal(api.current.anchor, null, "a close before the open delay keeps the card closed");
});
