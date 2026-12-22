import { useEffect, useRef, useState } from "react";

/**
 * Counts how many times a number has gone up, for keying a one-shot
 * animation: a new key is a new element, and a new element plays once.
 *
 * Zero until the first rise after the page has settled, and zero is the
 * caller's cue to draw the element plain - otherwise the first roster to
 * arrive would read as everybody wanting you at that instant.
 */
export function useBump(value: number, settled: boolean): number {
  const last = useRef<number | null>(null);
  const [bumps, setBumps] = useState(0);
  useEffect(() => {
    if (!settled) return;
    if (last.current !== null && value > last.current) setBumps((n) => n + 1);
    last.current = value;
  }, [value, settled]);
  return bumps;
}
