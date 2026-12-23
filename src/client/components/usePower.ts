import { useCallback, useEffect, useMemo, useState } from "react";
import { getAuth } from "firebase/auth";
import { authFetch, postJson } from "../api.js";
import { firebaseApp, firestore } from "../firebase-app.js";
import type { PowerAction, PowerTargetView } from "../../shared/power.js";
import { pickTargets, placeTargets, watchPower, type PowerReport, type PowerTarget } from "../power.js";
import { type Workstation } from "../workstations.js";

/** How often the machine serving this page is asked while something runs on it. */
const LOCAL_POLL_MS = 2_000;

/**
 * Every power target the account's computers control, from the daemon serving
 * this page (asked directly) and from every other computer (read from what it
 * publishes, so a target is there to see while the machine it powers is off).
 */
export function usePower(stations: readonly Workstation[]): {
  placed: ReturnType<typeof placeTargets>;
  act: (target: PowerTarget, action: PowerAction) => Promise<string | null>;
} {
  const [local, setLocal] = useState<PowerTargetView[]>([]);
  const [remote, setRemote] = useState<Map<string, { targets: PowerTargetView[]; at: number }>>(new Map());
  const uid = getAuth(firebaseApp()).currentUser?.uid ?? null;
  const others = stations.filter((station) => station.ref !== null);
  const key = others.map((station) => station.ref!.machineId).sort().join(",");

  const refresh = useCallback(async () => {
    try {
      const res = await authFetch("/api/power", undefined, { local: true });
      if (res.ok) setLocal(((await res.json()) as { targets?: PowerTargetView[] }).targets ?? []);
    } catch {
      // This daemon has no power controls to show, which is the usual case.
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  const running = local.some((target) => target.running !== null);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => { void refresh(); }, LOCAL_POLL_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);

  useEffect(() => {
    if (uid === null || key === "") { setRemote(new Map()); return; }
    const db = firestore();
    const stops = key.split(",").map((machineId) => watchPower(db, uid, machineId, (report) => {
      setRemote((held) => {
        const next = new Map(held);
        if (report === null) next.delete(machineId); else next.set(machineId, report);
        return next;
      });
    }));
    return () => stops.forEach((stop) => stop());
  }, [uid, key]);

  const placed = useMemo(() => {
    const here = stations.find((station) => station.ref === null);
    const reports: PowerReport[] = [];
    if (local.length > 0) {
      reports.push({
        controller: { name: here?.name ?? "This computer", ref: null, asleep: false },
        targets: local, reportedAt: Date.now(),
      });
    }
    for (const station of others) {
      const report = remote.get(station.ref!.machineId);
      if (!report || report.targets.length === 0) continue;
      reports.push({
        controller: { name: station.name, ref: station.ref, asleep: station.state === "asleep" },
        targets: report.targets, reportedAt: report.at,
      });
    }
    return placeTargets(stations, pickTargets(reports));
    // `others` is derived from `stations`.
  }, [stations, local, remote]);

  const act = useCallback(async (target: PowerTarget, action: PowerAction): Promise<string | null> => {
    try {
      const res = await postJson(
        `/api/power/${encodeURIComponent(target.name)}/${action}`, {}, { machine: target.controller.ref, local: target.controller.ref === null },
      );
      if (!res.ok) return ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "It did not accept that.";
      if (target.controller.ref === null) await refresh();
      return null;
    } catch {
      return "Could not reach the computer that controls it.";
    }
  }, [refresh]);

  return { placed, act };
}

