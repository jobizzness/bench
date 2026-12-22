import { useEffect } from "react";
import { groupRows, rowMatches, rowShown } from "../find.js";
import { projectName } from "../format.js";
import { useHiddenProjects } from "../hidden.js";
import { waitingKey } from "../waiting.js";
import { useBenchState } from "./context.js";
import { Row } from "./Row.js";
import { RosterGroup } from "./RosterGroup.js";
import { RosterSkeleton } from "./RosterSkeleton.js";
import type { Finder } from "./useFinder.js";

/**
 * Grouped by project, never flat. Working across many repos at once, a flat
 * list gives no way to tell which specialist belongs to which codebase.
 */
export function Roster({ finder, onNew }: {
  finder: Finder;
  /** Start a specialist, in the project that was looked for. */
  onNew: (project: string) => void;
}) {
  const { rows, selectedId, live, justAnswered } = useBenchState();
  // Kept out of this list by whoever is reading it. Not archived: see
  // hidden.ts - the specialists in there are still working.
  const hidden = useHiddenProjects();
  const { query, show, narrowed } = finder;
  const typed = query.trim();

  // Wherever it was opened from - the home screen, a workstation, a search -
  // the list should be showing where that is.
  useEffect(() => {
    if (selectedId === null || narrowed) return;
    document.querySelector('#roster-list .row[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId, narrowed]);

  // Nothing here yet is two different facts: the socket is live and has
  // genuinely said nobody is running (draw nothing further - #57 already
  // covers that with its own screen further up the tree), or it has not
  // settled either way and this is a cold open with no answer yet. Only the
  // second one gets the skeleton - the first already has an honest "empty"
  // to show, and the offline case (`live === false`) has its own banner;
  // a skeleton on top of that would promise a roster that is not coming.
  if (rows.length === 0 && live !== false) return <RosterSkeleton />;

  // Looking for something by name reaches into hidden projects: "nobody
  // matches" about somebody who is only hidden would be a lie. So does asking
  // who needs you.
  const shown = rows.filter((row) =>
    (typed !== "" || show === "needs" || !hidden.has(row.project))
    && rowShown(row, show)
    && !(show === "needs" && justAnswered.has(waitingKey(row)))
    && (typed === "" || rowMatches(row, typed)));

  if (shown.length === 0 && narrowed) {
    return (
      <li id="find-nobody">
        <p>{typed !== "" ? <>Nobody matches “{typed}”.</> : show === "needs" ? "Nobody needs you." : "Nobody is working."}</p>
        {typed !== "" && <button type="button" onClick={() => onNew(typed)}>New specialist in {typed}</button>}
      </li>
    );
  }

  // "Who is working" is a question about people, and with one or two a
  // project the headings were half the list. Each row says its project
  // instead, where its cost would be. A search keeps the headings: a project
  // is often the thing being looked for.
  if (show !== "all" && typed === "") {
    return (
      <li>
        <ul className="group-rows flat-rows">
          {groupRows(shown).flatMap(([project, all]) => all.map((row) => (
            <Row key={row.id} row={row} selected={row.id === selectedId} place={projectName(project)} />
          )))}
        </ul>
      </li>
    );
  }

  return (
    <>
      {groupRows(shown, typed, narrowed ? undefined : finder.folded).map(([project, all]) => (
        <RosterGroup
          key={project}
          project={project}
          rows={all}
          selectedId={selectedId}
          hidden={hidden.has(project)}
          narrowed={narrowed}
          open={narrowed || !finder.folded.has(project)}
          onFold={(open) => { if (!narrowed) finder.fold(project, open); }}
        />
      ))}
    </>
  );
}
