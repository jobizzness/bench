import { useCallback, useState } from "react";
import { recall, remember } from "../remembered.js";

const KEY = "read-reports";
/** Plenty for every specialist's latest report; oldest dropped first. */
const KEEP = 400;

/**
 * Which reports the developer has actually opened, by specialist and turn.
 *
 * A decision is about its report. Offering the options - or worse, popping
 * the question sheet over the screen - before the report has been opened
 * asked for an answer to something nobody had read. Until a report is in
 * here, the composer offers the report, not its options. Kept in the browser:
 * it is about this screen, like the theme.
 */
export function useReadReports(): {
  isRead: (sessionId: string, seq: number) => boolean;
  markRead: (sessionId: string, seq: number) => void;
} {
  const [read, setRead] = useState<string[]>(() => recall<string[]>(KEY, []));

  const isRead = useCallback((sessionId: string, seq: number) => read.includes(`${sessionId}:${seq}`), [read]);

  const markRead = useCallback((sessionId: string, seq: number) => {
    const key = `${sessionId}:${seq}`;
    setRead((current) => {
      if (current.includes(key)) return current;
      const next = [...current, key].slice(-KEEP);
      remember(KEY, next);
      return next;
    });
  }, []);

  return { isRead, markRead };
}
