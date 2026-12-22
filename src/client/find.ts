import type { RosterRow } from "../shared/types.js";
import { projectName } from "./format.js";
import { wantsAttention } from "./waiting.js";
import { shortName } from "./workstations.js";

export type Show = "all" | "needs" | "working";

const words = (text: string): string => text.toLowerCase().replace(/[-_./\\·]+/g, " ");
const tight = (text: string): string => words(text).replace(/\s+/g, "");

/** What somebody typed, as the pieces that all have to be found. */
function terms(query: string): string[] {
  return words(query).split(/\s+/).filter(Boolean);
}

/**
 * Whether a row answers what was typed.
 *
 * Every word has to land somewhere, but not in the same place: "anda inbox"
 * is a project and what somebody in it is doing. Names are also tried with
 * their punctuation gone, because nobody remembers whether it was
 * `cs-manager` or `csmanager`.
 */
export function rowMatches(row: RosterRow, query: string): boolean {
  const loose = words([
    projectName(row.project), row.label, row.role, row.detail, row.branch, row.machine ? shortName(row.machine.name) : "",
  ].join(" "));
  const names = `${tight(projectName(row.project))} ${tight(row.label)}`;
  return terms(query).every((term) => loose.includes(term) || names.includes(term));
}

export function rowShown(row: RosterRow, show: Show): boolean {
  if (show === "needs") return wantsAttention(row);
  if (show === "working") return row.status === "working" || row.status === "provisioning";
  return true;
}

/** How well a project answers a query, lowest first: named by it, holding
 * somebody named by it, or merely mentioning it. */
function rank(project: string, rows: readonly RosterRow[], query: string): number {
  const term = tight(query);
  if (tight(projectName(project)).startsWith(term)) return 0;
  if (rows.some((row) => tight(row.label).startsWith(term))) return 1;
  if (tight(projectName(project)).includes(term) || rows.some((row) => tight(row.label).includes(term))) return 2;
  return 3;
}

/**
 * The roster by project, in the order it is drawn.
 *
 * By name, so a project is where it was the last time you looked: arrival
 * order moved them whenever a machine reported in before another. A query
 * puts the best answer first instead, since the first is what Enter opens.
 * A project in `folded` sinks below the open ones (#220): folding says "not
 * now", and a one-line group left in the middle only pushes the open ones
 * down. Callers pass no `folded` while the list is narrowed, since every
 * group is drawn open then.
 */
export function groupRows(
  rows: readonly RosterRow[], query = "", folded: ReadonlySet<string> = new Set(),
): Array<[string, RosterRow[]]> {
  const groups = new Map<string, RosterRow[]>();
  for (const row of rows) {
    const held = groups.get(row.project);
    if (held) held.push(row);
    else groups.set(row.project, [row]);
  }
  const typed = query.trim() !== "";
  return [...groups.entries()].sort(([a, rowsA], [b, rowsB]) =>
    (typed ? rank(a, rowsA, query) - rank(b, rowsB, query) : 0)
    || Number(folded.has(a)) - Number(folded.has(b))
    || projectName(a).localeCompare(projectName(b), undefined, { sensitivity: "base", numeric: true })
    || a.localeCompare(b));
}

/** The part of a name to mark, or null when the match was somewhere else. */
export function hitIn(text: string, query: string): [number, number] | null {
  for (const term of terms(query)) {
    const at = words(text).length === text.length ? words(text).indexOf(term) : text.toLowerCase().indexOf(term);
    if (at !== -1) return [at, at + term.length];
  }
  return null;
}
