import type { CSSProperties } from "react";
import { rowShown, type Show } from "../find.js";
import { useHiddenProjects } from "../hidden.js";
import { waitingKey } from "../waiting.js";
import { FindMark } from "./FindMark.js";
import { FoldMark } from "./FoldMark.js";
import { useBenchState } from "./context.js";
import type { Finder as Finding } from "./useFinder.js";

/** Past this many, the list is longer than a glance. Below it the filters
 * would be more to read than the rows they filter. */
const WORTH_FILTERING = 5;

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");

/** The top of the roster: type to find, or cut it down to who matters. */
export function Finder({ finder }: { finder: Finding }) {
  const { rows, justAnswered } = useBenchState();
  const hidden = useHiddenProjects();
  if (rows.length === 0) return null;

  const visible = rows.filter((row) => !hidden.has(row.project));
  const shows: Array<{ id: Show; name: string; count: number }> = [
    { id: "all", name: "All", count: visible.length },
    // Hidden or not: hiding a project shortens the list, it does not stop
    // somebody in it needing you - see hidden.ts.
    { id: "needs", name: "Needs you", count: rows.filter((row) => rowShown(row, "needs") && !justAnswered.has(waitingKey(row))).length },
    { id: "working", name: "Working", count: visible.filter((row) => rowShown(row, "working")).length },
  ];
  const projects = [...new Set(visible.map((row) => row.project))];
  const allFolded = projects.every((project) => finder.folded.has(project));

  return (
    <div id="finder">
      <div id="find-field">
        <FindMark />
        <input
          id="find" ref={finder.input} type="text" autoComplete="off" spellCheck={false} enterKeyHint="go"
          aria-label="Find a project or specialist" placeholder="Find a project or specialist"
          value={finder.query}
          onChange={(event) => finder.setQuery(event.target.value)}
          onKeyDown={finder.onKeyDown}
        />
        {finder.query === ""
          ? <kbd>{isMac ? "⌘K" : "Ctrl K"}</kbd>
          : (
            <button
              type="button" id="find-clear" aria-label="Clear"
              onClick={() => { finder.setQuery(""); finder.input.current?.focus(); }}
            >×</button>
          )}
      </div>

      {rows.length > WORTH_FILTERING && (
        <div id="find-shows">
          <div className="shows" role="group" aria-label="Show" style={{ "--show-at": shows.findIndex((s) => s.id === finder.show) } as CSSProperties}>
            <span className="shows-glider" aria-hidden="true" />
            {shows.map(({ id, name, count }) => (
              <button key={id} type="button" data-show={id} aria-pressed={finder.show === id} onClick={() => finder.setShow(id)}>
                {name} <span className="shows-count">{count}</span>
              </button>
            ))}
          </div>
          {projects.length > 1 && (
            <button
              type="button" id="fold-all" data-folded={allFolded}
              // Folding says nothing while a search is holding groups open.
              disabled={finder.narrowed}
              aria-label={allFolded ? "Open every project" : "Fold every project"}
              title={allFolded ? "Open every project" : "Fold every project"}
              onClick={() => finder.foldAll(projects, allFolded)}
            ><FoldMark /></button>
          )}
        </div>
      )}
    </div>
  );
}
