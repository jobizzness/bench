import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import type { Show } from "../find.js";
import { recall, remember } from "../remembered.js";

/** Folded projects, by path. */
const FOLDED = "folded-projects";

export interface Finder {
  query: string;
  setQuery: (query: string) => void;
  show: Show;
  setShow: (show: Show) => void;
  /** Whether the list is anything less than all of it. */
  narrowed: boolean;
  /** The row Enter would open. */
  aimedId: string | null;
  input: RefObject<HTMLInputElement | null>;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  folded: ReadonlySet<string>;
  fold: (project: string, open: boolean) => void;
  foldAll: (projects: string[], open: boolean) => void;
}

/** The rows as they are on screen, which is the only place their order is
 * known: groups sort, nest and can be arranged by hand. */
const drawn = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>("#roster-list .row[data-id]")];

/**
 * Finding somebody on the roster without scrolling for them.
 *
 * It narrows the list that is already there rather than opening a second one
 * over it, so what you find is where it lives, with its project, its opener
 * and its colour - and there is one roster to learn.
 */
export function useFinder(selectedId: string | null): Finder {
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [aimedId, setAimedId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set(recall<string[]>(FOLDED, [])));

  const finding = query.trim() !== "";
  const narrowed = finding || show !== "all";

  // The best answer is the first one drawn, so a new query aims there.
  useEffect(() => {
    setAimedId(finding ? drawn()[0]?.dataset.id ?? null : null);
  }, [query, show, finding]);

  // A different list starts at its top, not as far down as the last one was.
  useEffect(() => {
    const list = document.querySelector("#roster-list");
    if (list && narrowed) list.scrollTop = 0;
  }, [query, show, narrowed]);

  // Opening somebody is the end of looking for them, however it was done.
  useEffect(() => { setQuery(""); }, [selectedId]);

  // Capture, and stopped there: the decision keys listen on the document too,
  // and to an intake a bare "k" means the question above.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (document.querySelector("dialog[open]") || !input.current) return;
      event.preventDefault();
      event.stopPropagation();
      input.current.focus();
      input.current.select();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (query !== "") setQuery("");
      else input.current?.blur();
      return;
    }
    if (!finding) return;
    const rows = drawn();
    const at = rows.findIndex((el) => el.dataset.id === aimedId);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = rows[Math.min(rows.length - 1, Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)))];
      setAimedId(next?.dataset.id ?? null);
      next?.scrollIntoView?.({ block: "nearest" });
    }
    if (event.key === "Enter") {
      event.preventDefault();
      // A row can leave between being aimed at and being opened.
      const target = rows[at] ?? rows[0];
      if (!target) return;
      target.click();
      setQuery("");
      input.current?.blur();
    }
  };

  const fold = useCallback((project: string, open: boolean) => {
    setFolded((current) => {
      if (current.has(project) === !open) return current;
      const next = new Set(current);
      if (open) next.delete(project); else next.add(project);
      remember(FOLDED, [...next]);
      return next;
    });
  }, []);

  const foldAll = useCallback((projects: string[], open: boolean) => {
    setFolded((current) => {
      const next = new Set(current);
      for (const project of projects) if (open) next.delete(project); else next.add(project);
      remember(FOLDED, [...next]);
      return next;
    });
  }, []);

  return { query, setQuery, show, setShow, narrowed, aimedId, input, onKeyDown, folded, fold, foldAll };
}
