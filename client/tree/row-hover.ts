import { useCallback, useEffect, useRef, useState } from "react";
import type { View } from "react-native";

type WindowEvents = {
  addEventListener?: (type: string, fn: (event?: { target?: unknown }) => void, capture?: boolean) => void;
  removeEventListener?: (type: string, fn: (event?: { target?: unknown }) => void, capture?: boolean) => void;
};

/** Whether the pointer is on a row: put `ref` on the row and call `enter` and `leave` from its pointer events. */
export function useRowHover() {
  const ref = useRef<View>(null);
  const [hovered, setHovered] = useState(false);
  const enter = useCallback(() => setHovered(true), []);
  const leave = useCallback(() => setHovered(false), []);

  // A re-render that moves the row's node in the DOM (a resort, a pin) leaves the browser's hover on
  // it and fires no pointerleave, so the row would stay hovered. While the pointer is on the row,
  // every move or press that is not on the row ends that.
  useEffect(() => {
    if (!hovered) return;
    const target = globalThis as unknown as WindowEvents;
    const off = (event?: { target?: unknown }) => {
      const node = ref.current as unknown as { contains?(other: unknown): boolean } | null;
      if (!node?.contains?.(event?.target)) leave();
    };
    target.addEventListener?.("pointermove", off, true);
    target.addEventListener?.("pointerdown", off, true);
    return () => {
      target.removeEventListener?.("pointermove", off, true);
      target.removeEventListener?.("pointerdown", off, true);
    };
  }, [hovered, leave]);

  return { ref, hovered, enter, leave };
}
