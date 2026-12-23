/**
 * Power controls for a machine that may have no daemon to ask: what a target
 * is doing, in the shape the controller daemon serves and publishes and the
 * cockpit draws. Bench knows nothing about clouds - a target is three or four
 * commands the developer configured on the controller (#215).
 */
export type PowerState = "off" | "starting" | "running" | "stopping" | "unknown";

export const POWER_ACTIONS = ["start", "stop", "stopForce", "status"] as const;
export type PowerAction = (typeof POWER_ACTIONS)[number];

export function isPowerAction(value: string): value is PowerAction {
  return (POWER_ACTIONS as readonly string[]).includes(value);
}

/** How many lines of a command's output are kept to show. */
export const POWER_OUTPUT_LINES = 200;

export interface PowerTargetView {
  name: string;
  label: string;
  /** Ties the target to its own machine's row, so the workstation is one
   * card and not "a power entry" plus "a machine". */
  matchHostname: string | null;
  state: PowerState;
  /** The line a state was read from. Shown when the state is `unknown`. */
  line: string;
  /** When `status` last ran to completion, or null if it never has. */
  checkedAt: number | null;
  /** Whether `stopForce` is configured, and so "Shut down anyway" exists. */
  canForce: boolean;
  /** The action in progress, and since when. */
  running: { action: PowerAction; since: number } | null;
  /** The last action that finished, and how. */
  last: { action: PowerAction; code: number | null; at: number } | null;
  output: string[];
}

const STATE_WORD = /\b(running|stopped|terminated|off|starting|stopping)\b/i;
const STATE_OF: Record<string, PowerState> = {
  running: "running", stopped: "off", terminated: "off", off: "off", starting: "starting", stopping: "stopping",
};

/** The first line of `status` output that names a state. Anything else is
 * `unknown`, with the first non-empty line kept to show. */
export function parseState(lines: readonly string[]): { state: PowerState; line: string } {
  for (const line of lines) {
    const word = STATE_WORD.exec(line);
    if (word) return { state: STATE_OF[word[1].toLowerCase()], line: line.trim() };
  }
  return { state: "unknown", line: lines.find((line) => line.trim() !== "")?.trim() ?? "" };
}
