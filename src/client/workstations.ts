import type { RosterRow } from "../shared/types.js";
import type { MachineRef } from "./api.js";

/**
 * How long a machine that is up may say nothing before "waking" stops being
 * the likely explanation. An idle daemon notices a new viewer on its 60s
 * presence poll and mirrors straight after, so past this it is up and has
 * nothing broadcast - which used to be reported as waking for as long as the
 * page stayed open.
 */
export const WAKING_GRACE_MS = 90_000;

export type StationState =
  /** Up, and its broadcast specialists are on the roster. */
  | "awake"
  /** Up, and may yet say something - see `WAKING_GRACE_MS`. */
  | "waking"
  /** Up, with nothing on it broadcast. */
  | "quiet"
  /** No heartbeat. What is on the roster from it is its last-known state. */
  | "asleep";

/** One computer running Bench, as the cockpit draws it. */
export interface Workstation {
  /** The account's id for it. Null only for a machine serving this page with
   * remote switched off, which has never been given one. */
  id: string | null;
  name: string;
  /** Serving this page, so everything about it arrives over the socket. */
  here: boolean;
  state: StationState;
  /** Null when it has never been recorded, which is this machine with remote
   * off - there is nobody it has been away from. */
  lastSeen: number | null;
  platform: string;
  version: string;
  /** Near its daily Firestore limit and updating slowly - see
   * `degradedMachines` in useRoster.ts. */
  slow: boolean;
  /** How a request reaches it: null is directly. */
  ref: MachineRef | null;
  /** The OS hostname when its document has one - what a power entry's
   * `matchHostname` is compared with. */
  host?: string;
}

/**
 * A machine's name in a heading. A cloud VM is named by its internal DNS
 * entry - `ws.asia-southeast1-a.c.project.internal` - of which the first
 * word is the name and the rest is an address.
 */
export function shortName(name: string): string {
  return /\.(internal|local|lan)$/i.test(name) ? name.split(".")[0] : name;
}

const PLATFORM: Record<string, string> = { linux: "Linux", darwin: "macOS", win32: "Windows" };

export function platformName(platform: string): string {
  return PLATFORM[platform] ?? platform;
}

/** A row belongs to a machine by id, or to this one by carrying no machine
 * at all - see `RosterRow.machine`. */
export function rowsOn(station: Workstation, rows: readonly RosterRow[]): RosterRow[] {
  return rows.filter((row) => (row.machine ? row.machine.id === station.id : station.here));
}

/** One thing to call a machine in a list of choices, unique even for the
 * machine that has no id. */
export function stationKey(station: Workstation): string {
  return station.id ?? "here";
}

/**
 * Whether naming the machine on every row would tell two rows apart. All on
 * one machine, it is the same word down the whole column.
 */
export function machinesDiffer(rows: readonly RosterRow[]): boolean {
  return new Set(rows.map((row) => row.machine?.id ?? null)).size > 1;
}
