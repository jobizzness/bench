import { doc, onSnapshot, type Firestore, type Unsubscribe } from "firebase/firestore";
import { decode } from "../shared/remote-codec.js";
import type { PowerTargetView } from "../shared/power.js";
import type { MachineRef } from "./api.js";
import { shortName, stationKey, type Workstation } from "./workstations.js";

/** A power target, and which machine's daemon carries out what is asked of it. */
export interface PowerTarget extends PowerTargetView {
  controller: { name: string; ref: MachineRef | null; asleep: boolean };
  /** When that controller said so. */
  reportedAt: number;
}

/** What one controller said about its targets. */
export interface PowerReport {
  controller: PowerTarget["controller"];
  targets: PowerTargetView[];
  reportedAt: number;
}

/** `users/{uid}/machines/{controller}/power/state`, which the controller
 * keeps written while it is up - so a target is there to see even when the
 * machine it powers is off. Null while nothing is published. */
export function watchPower(
  db: Firestore, uid: string, machineId: string, onChange: (report: { targets: PowerTargetView[]; at: number } | null) => void,
): Unsubscribe {
  return onSnapshot(doc(db, `users/${uid}/machines/${machineId}/power/state`), (snapshot) => {
    if (!snapshot.exists()) { onChange(null); return; }
    const data = snapshot.data();
    onChange({ targets: decode<PowerTargetView[]>(String(data.payload ?? "[]")), at: Number(data.at ?? 0) });
  }, () => onChange(null));
}

/**
 * One entry per target name. Two controllers configuring the same target is
 * the developer's doing; the one that reported last is the one to believe,
 * and the card says which it was.
 */
export function pickTargets(reports: readonly PowerReport[]): PowerTarget[] {
  const chosen = new Map<string, PowerTarget>();
  for (const report of reports) {
    for (const view of report.targets) {
      const held = chosen.get(view.name);
      if (held && held.reportedAt >= report.reportedAt) continue;
      chosen.set(view.name, { ...view, controller: report.controller, reportedAt: report.reportedAt });
    }
  }
  return [...chosen.values()];
}

/** Whether a target's `matchHostname` names this machine: the hostname when
 * its document carries one, its name otherwise, either as a bare or a cloud
 * DNS name. */
export function matches(target: PowerTargetView, station: Workstation): boolean {
  if (target.matchHostname === null) return false;
  const want = shortName(target.matchHostname).toLowerCase();
  return [station.host, station.name].some((name) => name && shortName(name).toLowerCase() === want);
}

/** Each target on the machine it powers, and the targets with no machine
 * yet - an off VM whose own Bench has never registered. */
export function placeTargets(
  stations: readonly Workstation[], targets: readonly PowerTarget[],
): { byStation: Map<string, PowerTarget>; alone: PowerTarget[] } {
  const byStation = new Map<string, PowerTarget>();
  const alone: PowerTarget[] = [];
  for (const target of targets) {
    const home = stations.find((station) => matches(target, station));
    if (home) byStation.set(stationKey(home), target);
    else alone.push(target);
  }
  return { byStation, alone };
}

export interface PowerControls {
  /** Why there is nothing to press, when that is the reason. */
  note: string | null;
  start: boolean;
  stop: boolean;
  check: boolean;
  /** "Shut down anyway": the last stop was refused and a force exists. */
  force: boolean;
}

export function powerControls(target: PowerTarget): PowerControls {
  const none = { start: false, stop: false, check: false, force: false };
  if (target.controller.asleep) return { ...none, note: "Controller offline." };
  if (target.running) return { ...none, note: null };
  const refused = target.last !== null && (target.last.action === "stop" || target.last.action === "stopForce")
    && target.last.code !== 0 && target.state !== "off";
  return {
    note: null,
    // Unknown offers both (#227): a status line that does not parse must not
    // lock the developer out of their own machine.
    start: target.state === "off" || target.state === "unknown",
    stop: target.state === "running" || target.state === "unknown",
    check: true,
    force: refused && target.canForce,
  };
}
