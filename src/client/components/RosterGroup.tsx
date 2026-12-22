import { useMemo, useState } from "react";
import type { RosterRow } from "../../shared/types.js";
import { waitingKey, wantsAttention } from "../waiting.js";
import { useBenchState } from "./context.js";
import { projectName } from "../format.js";
import { TargetEditor } from "./TargetEditor.js";
import { inOrder, rememberOrder, savedOrder } from "../order.js";
import { hideProject, showProject } from "../hidden.js";
import { Hit } from "./Hit.js";
import { Row } from "./Row.js";
import { SubRows } from "./SubRows.js";
import { useRowOrder } from "./useRowOrder.js";

/** As many as fit beside a project's name. The count says the rest. */
const PIPS = 10;

/** Who matters first, so the ones cut off are the ones doing nothing. */
function settledFirst(rows: RosterRow[], justAnswered: ReadonlySet<string>): RosterRow[] {
  const weight = (row: RosterRow) =>
    wantsAttention(row) && !justAnswered.has(waitingKey(row)) ? 0
      : row.status === "crashed" || row.status === "provisioning_failed" ? 1
        : row.status === "working" || row.status === "provisioning" ? 2 : 3;
  return [...rows].sort((a, b) => weight(a) - weight(b));
}

/** Every row in the group, by the id of whoever opened it with `bench new`.
 * A row whose opener has since closed - or was never in this group, which a
 * restored roster cannot rule out - has nobody to nest under, so it is left
 * out: that row surfaces at the top level instead, rather than vanishing. */
function childrenByOpener(rows: RosterRow[]): Map<string, RosterRow[]> {
  const ids = new Set(rows.map((row) => row.id));
  const map = new Map<string, RosterRow[]>();
  for (const row of rows) {
    if (row.createdBy === null || !ids.has(row.createdBy)) continue;
    const siblings = map.get(row.createdBy);
    if (siblings) siblings.push(row);
    else map.set(row.createdBy, [row]);
  }
  return map;
}

/**
 * One project's specialists, and the order they are drawn in.
 *
 * Two orders are possible and the developer chooses between them by acting.
 * Left alone, a group puts whoever is waiting on you first - several can need
 * you at once, and that ordering is what makes the next one findable. Drag a
 * row and the group is yours from then on: the arrangement you made is the
 * thing you are relying on, and a list that rearranged itself underneath it
 * would be no arrangement at all. The rail still says who is waiting, and so
 * does the count in the summary.
 */
export function RosterGroup({ project, rows, selectedId, open, hidden = false, narrowed = false, onFold }: {
  project: string;
  rows: RosterRow[];
  selectedId: string | null;
  open: boolean;
  /** Found by a search, though it is kept off the list. */
  hidden?: boolean;
  /** These are some of its rows, not all of them - so there is no order here
   * to rearrange. Dropping one would save the order of the few on screen as
   * the order of the whole project. */
  narrowed?: boolean;
  onFold: (open: boolean) => void;
}) {
  // Read once on the way in and kept here after that, so a roster arriving
  // over the socket does not send the page back to localStorage mid-drag.
  const [hand, setHand] = useState<string[] | null>(() => savedOrder()[project] ?? null);

  // What is under what. A tab another specialist opened is drawn nested under
  // it rather than as one more thing in this list - see childrenByOpener -
  // so only the rows nobody opened take part in the ordering below.
  const childrenOf = useMemo(() => childrenByOpener(rows), [rows]);
  const nestedIds = useMemo(() => new Set([...childrenOf.values()].flat().map((row) => row.id)), [childrenOf]);
  const roots = rows.filter((row) => !nestedIds.has(row.id));

  const settled = hand === null
    ? [...roots].sort((a, b) => Number(wantsAttention(b)) - Number(wantsAttention(a)))
    : inOrder(roots, hand);
  const { rows: drawn, held, take, nudge } = useRowOrder(settled, (ids) => {
    setHand(ids);
    rememberOrder(project, ids);
  });

  // Everyone who wants you, nested or not - the count in the summary is a
  // promise about the whole group, not just its top level. One you have just
  // answered is not waiting on you, whatever the roster has yet to say.
  const { justAnswered } = useBenchState();
  const waiting = rows.filter((row) => wantsAttention(row) && !justAnswered.has(waitingKey(row))).length;

  return (
    <details
      className="group"
      open={open}
      onToggle={(event) => onFold((event.currentTarget as HTMLDetailsElement).open)}
    >
      <summary title={project} data-holds-selected={!open && rows.some((row) => row.id === selectedId)}>
        <span><Hit text={projectName(project)} /></span>
        {/* On hover, in the gap the layout already leaves. A control that is
            always there is a control you read past every time, and this one
            is used about twice a month. */}
        <button
          type="button"
          className="hide-project"
          data-hidden={hidden}
          title={hidden ? `Put ${projectName(project)} back on this roster` : `Hide ${projectName(project)} from this roster`}
          aria-label={`${hidden ? "Unhide" : "Hide"} ${projectName(project)}`}
          onClick={(event) => {
            // Inside a summary, a click is a fold unless it is stopped.
            event.preventDefault();
            event.stopPropagation();
            if (hidden) showProject(project); else hideProject(project);
          }}
        >
          {hidden ? "unhide" : "hide"}
        </button>
        <TargetEditor project={project} />
        {/* Folded, the project still says what is going on in it: one dot a
            specialist, in the colour its rail would be. */}
        {!open && (
          <span className="pips" aria-hidden="true">
            {settledFirst(rows, justAnswered).slice(0, PIPS).map((row) => (
              <i key={row.id} data-status={row.status} data-waiting={wantsAttention(row) && !justAnswered.has(waitingKey(row))} />
            ))}
          </span>
        )}
        <span className="count" data-waiting={waiting > 0}>
          {waiting > 0 ? `${waiting} waiting` : String(rows.length)}
        </span>
      </summary>
      <ul className="group-rows" data-dragging={held !== null}>
        {drawn.map((row, index) => (
          <Row
            key={row.id}
            row={row}
            selected={row.id === selectedId}
            held={row.id === held}
            onTake={narrowed ? undefined : (event) => take(event, index)}
            onNudge={narrowed ? undefined : (by) => nudge(index, by)}
          >
            <SubRows parentId={row.id} childrenOf={childrenOf} selectedId={selectedId} />
          </Row>
        ))}
      </ul>
    </details>
  );
}
