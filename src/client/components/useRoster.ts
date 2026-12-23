import { useEffect, useMemo, useRef, useState } from "react";
import { getAuth } from "firebase/auth";
import type { Firestore } from "firebase/firestore";
import type { RosterRow } from "../../shared/types.js";
import type { SelfUpdateStatus } from "../../shared/self-update.js";
import { eventsUrl, linkIsStale, routeSession, setActiveMachine } from "../api.js";
import { shouldReconnect } from "../reconnect.js";
import { firebaseApp, firestore } from "../firebase-app.js";
import {
  watchMachines, watchMachineRoster, machineIsAsleep, mergeMachineRosters, sessionOwners,
  type RemoteMachine, type MachineRoster,
} from "../remote-roster.js";
import { heartbeat, stopWatching, deviceId, HEARTBEAT_MS } from "../remote-presence.js";
import { useLocalMachineId } from "./useLocalMachineId.js";
import { WAKING_GRACE_MS, type Workstation } from "../workstations.js";

export interface Roster {
  rows: RosterRow[];
  /** Whether the socket is up. `null` until the first one has settled either
   * way, so a page that is still connecting says nothing rather than
   * announcing a problem it does not have yet. */
  live: boolean | null;
  /** A remote machine whose daemon is running (`lastSeen` fresh) but has not
   * mirrored anything for this viewer yet - idling machines take up to a
   * minute to notice a new viewer and start mirroring again (see "Broadcast
   * gates the poll" in the design). Shown as waking rather than inventing an
   * empty roster for it; see `App.tsx`. Cannot always be told apart from a
   * machine with nothing broadcast on it at all - both look the same from
   * here - so it is only said for as long as waking could still be true,
   * see `WAKING_GRACE_MS`. */
  wakingMachines: RemoteMachine[];
  /** Every computer running Bench on this account, the one serving this page
   * first. */
  workstations: Workstation[];
  /** A remote machine whose own daemon says it is spending its Firestore
   * write budget faster than it would like - see "The write budget" in the
   * design. The cockpit says so rather than quietly slowing down unnoticed. */
  degradedMachines: RemoteMachine[];
  /** Which machine Settings currently answers for, in a word - `null` for
   * the machine that served this page, a name for anything else. See
   * "Machine-global routes" in the design and `SettingsDialog.tsx`, the one
   * place this is shown. The Profile dialog's routes do not follow this -
   * they pass `local: true` to `authFetch`/`postJson` instead, see
   * `CredentialSection.tsx` and `api.ts` - so this name describes Settings
   * alone, not "the machine-global routes" as a whole (#139). */
  activeMachineName: string | null;
  /** Said when the developer's pinned Anthropic credential is not the one
   * actually running - `null` when there is nothing to say. See
   * `pinnedKeyNotice` in registry.ts. */
  pinnedKeyNotice: string | null;
  /** Whether Bench's own checkout is behind its remote or has moved past the
   * commit this daemon booted from - `null` before the first push, or on a
   * daemon that could not read its own git state. See `SelfUpdateStatus`
   * and `UpdateButton.tsx` (#146). */
  selfUpdate: SelfUpdateStatus | null;
  /** Ids that were not on any roster this client has held before now - one
   * push's worth, not cumulative. `Row.tsx` reads this once, at its own
   * mount, to decide whether it is a specialist genuinely appearing rather
   * than one merely being drawn again (#82). Never populated by the first
   * roster this client ever sees, empty or not - see the comment in
   * `useRoster` below. */
  newIds: ReadonlySet<string>;
}

/**
 * The roster, pushed over a socket the daemon owns. The daemon outlives the
 * page, so a dropped connection is reconnected - but a refused one is not,
 * because the token will not become valid by asking again.
 *
 * Whether the socket is up is part of what this hook knows, and it is not a
 * detail: installed on a phone, the cockpit is opened away from the daemon
 * all the time, and a roster of nobody looks exactly like having lost
 * everybody.
 *
 * Byte-for-byte what this hook was before #46 - same socket, same reconnect,
 * same `live` semantics. `useRemoteRoster` below is what gets merged in on
 * top, and it is a true no-op with nobody signed into Firebase in this
 * browser: no listener, no heartbeat, no Firestore call at all.
 */
function useLocalRoster(): Pick<Roster, "rows" | "live" | "pinnedKeyNotice" | "selfUpdate"> {
  const [rows, setRows] = useState<RosterRow[]>([]);
  const [live, setLive] = useState<boolean | null>(null);
  const [pinnedKeyNotice, setPinnedKeyNotice] = useState<string | null>(null);
  const [selfUpdate, setSelfUpdate] = useState<SelfUpdateStatus | null>(null);

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      const where = eventsUrl();
      // Nowhere to connect to: the page has not been told where its daemon
      // is, and the setup dialog is what is in front of the developer.
      if (where === null) return;
      socket = new WebSocket(where);

      socket.onopen = () => { if (!disposed) setLive(true); };

      socket.onmessage = (event) => {
        const message = JSON.parse(String(event.data));
        if (message.type === "roster") {
          setRows(message.rows as RosterRow[]);
          setPinnedKeyNotice((message.pinnedKeyNotice as string | null | undefined) ?? null);
          setSelfUpdate((message.selfUpdate as SelfUpdateStatus | null | undefined) ?? null);
        }
      };

      socket.onclose = (event) => {
        if (disposed) return;
        // A refused socket is a stale link, which has its own banner. Saying
        // "not connected" underneath it would be describing the same silence
        // twice, and only one of the two can be acted on.
        if (!shouldReconnect(event.code)) { linkIsStale(); return; }
        setLive(false);
        timer = setTimeout(connect, 1000);
      };
    };

    connect();
    return () => {
      disposed = true;
      clearTimeout(timer);
      socket?.close();
    };
  }, []);

  return { rows, live, pinnedKeyNotice, selfUpdate };
}

/**
 * Every other machine on the account, merged in - broadcast specialists
 * only, exactly as each machine's own daemon chose to mirror them. See "The
 * merged roster" in the design.
 *
 * Gated on this browser holding a signed-in Firebase user, checked once
 * rather than subscribed to: the sign-in itself happens on its own page (see
 * `useFirebaseUser.ts`), which reloads into a freshly signed-in cockpit
 * rather than flipping this hook's state live.
 */
function useRemoteRoster(watching: string | null): {
  rows: RosterRow[]; uid: string | null; wakingMachines: RemoteMachine[]; degradedMachines: RemoteMachine[];
  machines: RemoteMachine[]; localId: string | null; localMachine: RemoteMachine | null;
  mirrored: ReadonlySet<string>;
} {
  const uid = getAuth(firebaseApp()).currentUser?.uid ?? null;
  const db: Firestore | null = uid === null ? null : firestore();
  const [allMachines, setAllMachines] = useState<RemoteMachine[]>([]);
  const [byMachine, setByMachine] = useState<Map<string, MachineRoster>>(new Map());

  useEffect(() => {
    if (db === null || uid === null) { setAllMachines([]); return; }
    return watchMachines(db, uid, setAllMachines);
  }, [db, uid]);

  // Re-asked whenever the account's machines change, which is what catches
  // this machine registering itself after the cockpit already mounted - see
  // `useLocalMachineId`.
  const local = useLocalMachineId(allMachines.map((m) => m.id).sort().join(","));

  /**
   * Every machine on the account except the one that served this page.
   *
   * That machine is already answering over the local socket, so mirroring it
   * through Firestore buys nothing and costs a great deal: a heartbeat to
   * its own presence document is what tells its daemon a viewer has arrived,
   * and the daemon answers by running its full watched loop - a presence
   * poll every five seconds, a command list every two, and the mirror. A
   * signed-in cockpit left open on the developer's own desk therefore spent
   * 60,456 reads a day publishing a roster it already had. The rows looked
   * right the whole time, because the merge below dedupes by session id, so
   * nothing surfaced it.
   */
  const machines = useMemo(
    () => (local.id === null ? allMachines : allMachines.filter((m) => m.id !== local.id)),
    [allMachines, local.id],
  );

  useEffect(() => {
    if (db === null || uid === null || !local.settled || machines.length === 0) return;
    const unsubscribers = machines.map((machine) =>
      watchMachineRoster(db, uid, machine.id, (roster) => {
        setByMachine((prev) => {
          const next = new Map(prev);
          if (roster === null) next.delete(machine.id); else next.set(machine.id, roster);
          return next;
        });
      }));
    return () => { for (const unsubscribe of unsubscribers) unsubscribe(); };
  }, [db, uid, local.settled, machines]);

  /**
   * What a beat needs to know, held in a ref rather than read from the
   * closure. The interval effect below must re-run only when the *set of
   * machines* changes, and `byMachine` is a fresh Map on every mirror update.
   * Depending on `byMachine` restarted the interval and beat again each time,
   * so a watched live turn heartbeated every two seconds instead of every
   * sixty: ~1,800 writes an hour where the design budgets 60.
   */
  const watchedOwner = watching === null ? null : machineOwning(byMachine, machines, watching);
  const beatState = useRef({ watching, watchedOwner, machines });
  beatState.current = { watching, watchedOwner, machines };
  const lastSentWatching = useRef(new Map<string, string | null>());

  /** Only the identity of the machines matters here, not the objects - a
   * fresh but value-identical array from a `lastSeen` touch must not
   * restart the interval. */
  const machineKey = machines.map((m) => m.id).join(",");

  // Presence: one heartbeat per remote machine, on a plain interval, only
  // while this tab is visible - see "Presence gates the mirror" in the
  // design. Announcing this page is the one thing it does unconditionally;
  // which session it is watching rides along, but only to the one machine
  // that session is actually on, so the right daemon mirrors its detail.
  useEffect(() => {
    if (db === null || uid === null || !local.settled || machineKey === "") return;
    const id = deviceId();

    const beat = () => {
      if (document.visibilityState !== "visible") return;
      const { watching: open, watchedOwner: owner, machines: known } = beatState.current;
      for (const machine of known) {
        const target = machine.id === owner ? open : null;
        lastSentWatching.current.set(machine.id, target);
        void heartbeat(db, uid, machine.id, id, target);
      }
    };

    /**
     * The way out, which nothing used to take. `stopWatching` has always
     * been here for it; with no caller, a phone going into a pocket and a
     * tab being closed both left the daemon mirroring into an empty room
     * for the full three-minute stale window. Withdrawing the entry
     * outright means the next poll - five seconds, not three minutes -
     * finds nobody and stands the mirror down.
     */
    const leave = () => {
      lastSentWatching.current.clear();
      for (const machine of beatState.current.machines) void stopWatching(db, uid, machine.id, id);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") beat();
      else leave();
    };

    beat();
    const timer = setInterval(beat, HEARTBEAT_MS);
    document.addEventListener("visibilitychange", onVisibilityChange);
    // `pagehide` rather than `beforeunload`: it is the one that fires when a
    // page goes into the back/forward cache, which is where a phone's tab
    // usually goes rather than being torn down.
    window.addEventListener("pagehide", leave);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", leave);
    };
  }, [db, uid, local.settled, machineKey]);

  // When the selected specialist changes (or its owning machine's roster
  // arrives for the first time), tell the affected machine(s) immediately
  // rather than waiting up to HEARTBEAT_MS (60s) for the interval timer.
  // Keyed on the primitive `watching` and `watchedOwner` strings - never on
  // `byMachine` itself - so 2s mirror updates do not trigger extra writes.
  useEffect(() => {
    if (db === null || uid === null || !local.settled || machineKey === "") return;
    if (document.visibilityState !== "visible") return;
    const id = deviceId();
    for (const machine of beatState.current.machines) {
      const target = machine.id === watchedOwner ? watching : null;
      if (lastSentWatching.current.get(machine.id) === target) continue;
      lastSentWatching.current.set(machine.id, target);
      void heartbeat(db, uid, machine.id, id, target);
    }
  }, [db, uid, local.settled, machineKey, watching, watchedOwner]);

  // Deduped by session id - see `mergeMachineRosters` and #213.
  const rows = useMemo(
    () => (uid === null ? [] : mergeMachineRosters(byMachine, machines, Date.now())),
    [byMachine, machines, uid],
  );

  // When each machine was first seen up with nothing to say, so "waking" can
  // run out. Kept across renders and dropped the moment it mirrors or sleeps.
  const silentSince = useRef(new Map<string, number>());
  const [graceTick, setGraceTick] = useState(0);
  const wakingMachines = useMemo(() => {
    const now = Date.now();
    const silent = machines.filter((m) => !machineIsAsleep(m, now) && !byMachine.has(m.id));
    const ids = new Set(silent.map((m) => m.id));
    for (const id of silentSince.current.keys()) if (!ids.has(id)) silentSince.current.delete(id);
    for (const id of ids) if (!silentSince.current.has(id)) silentSince.current.set(id, now);
    return silent.filter((m) => now - silentSince.current.get(m.id)! < WAKING_GRACE_MS);
  }, [machines, byMachine, graceTick]);

  // Nothing else is guaranteed to re-render when the grace runs out: a quiet
  // machine is one that sends nothing.
  const wakingKey = wakingMachines.map((m) => m.id).join(",");
  useEffect(() => {
    if (wakingKey === "") return;
    const oldest = Math.min(...wakingKey.split(",").map((id) => silentSince.current.get(id) ?? Date.now()));
    const timer = setTimeout(() => setGraceTick((n) => n + 1), Math.max(0, oldest + WAKING_GRACE_MS - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [wakingKey, graceTick]);

  const degradedMachines = useMemo(
    () => machines.filter((m) => byMachine.get(m.id)?.degraded === true),
    [machines, byMachine],
  );

  const localMachine = allMachines.find((m) => m.id === local.id) ?? null;
  const mirrored = useMemo(() => new Set(byMachine.keys()), [byMachine]);

  return { rows, uid, wakingMachines, degradedMachines, machines, localId: local.id, localMachine, mirrored };
}

/** Which of the currently-mirrored machines a session actually belongs to,
 * so a heartbeat's `watching` field never names a session to a machine that
 * does not have it. When two machines mirror it, the fresher one - the same
 * rule the merged rows use, so the heartbeat goes to the machine whose row
 * is on screen, not to a dead entry (#213). */
function machineOwning(
  byMachine: Map<string, MachineRoster>, machines: readonly RemoteMachine[], sessionId: string,
): string | null {
  return sessionOwners(byMachine, machines).get(sessionId)?.id ?? null;
}

/**
 * `watching` is the session this page currently has open, so the right
 * machine mirrors its detail and heartbeats it correctly - see
 * `useRemoteRoster`. Every existing caller passes nothing, which is exactly
 * "not watching anything in particular" and changes nothing about the local
 * socket.
 */
const NO_NEW_IDS: ReadonlySet<string> = new Set();

/**
 * Which ids in `rows` were not on any roster this hook has already folded
 * into `seen` - and advances `seen` to match. Kept out of `useRoster` itself
 * only because the "first snapshot never counts" rule below needs its own
 * pair of refs and reads more plainly on its own.
 *
 * The one thing this has to get right, for #82's own acceptance criteria:
 * a cold open must not treat its first roster as twenty arrivals. The
 * naive version - seed `seen` from whatever `rows` holds the first time this
 * runs - does not survive the app's own startup order: the very first render
 * always has `rows === []` (the socket has not answered yet), so seeding
 * from that seeds nothing, and the *next* render - the real roster landing -
 * would find every id missing from an empty `seen` and call all of them new.
 * `loaded` is the fix: it only flips once `rows` has actually held something,
 * and `newIds` refuses to report anything until it has. A `rows` that starts
 * non-empty (unlikely, but not impossible if a socket resolves unusually
 * fast) is handled the same way - the render that first sees it is the one
 * `loaded` flips on, so that render still reports nothing.
 */
function useNewRosterIds(rows: RosterRow[]): ReadonlySet<string> {
  const seen = useRef<Set<string>>(new Set());
  const loaded = useRef(false);

  const newIds = useMemo(() => {
    if (!loaded.current) return NO_NEW_IDS;
    const fresh = rows.filter((row) => !seen.current.has(row.id));
    return fresh.length === 0 ? NO_NEW_IDS : new Set(fresh.map((row) => row.id));
  }, [rows]);

  useEffect(() => {
    if (rows.length > 0) loaded.current = true;
    for (const row of rows) seen.current.add(row.id);
  }, [rows]);

  return newIds;
}

export function useRoster(watching: string | null = null): Roster {
  const local = useLocalRoster();
  const remote = useRemoteRoster(watching);

  const routedIds = useRef<Set<string>>(new Set());
  const rows = useMemo(() => {
    const localIds = new Set(local.rows.map((r) => r.id));
    const currentIds = new Set<string>();

    // Synchronously enforce local routing for all local socket sessions
    for (const r of local.rows) {
      routeSession(r.id, null);
      currentIds.add(r.id);
    }

    // Synchronously route remote sessions that are not on local
    if (remote.rows.length > 0) {
      for (const r of remote.rows) {
        if (!localIds.has(r.id) && r.machine && remote.uid) {
          routeSession(r.id, { uid: remote.uid, machineId: r.machine.id });
          currentIds.add(r.id);
        }
      }
    }

    // Un-route any previously routed sessions that dropped off
    for (const id of routedIds.current) {
      if (!currentIds.has(id)) {
        routeSession(id, null);
      }
    }
    routedIds.current = currentIds;

    if (remote.rows.length === 0) return local.rows;
    return [...local.rows, ...remote.rows.filter((r) => !localIds.has(r.id))];
  }, [local.rows, remote.rows, remote.uid]);

  const newIds = useNewRosterIds(rows);

  // Machine-global routes - Settings, the project list - follow whichever
  // machine the open specialist is on, defaulting to local; see
  // "Machine-global routes" in the design. Kept in sync here rather than
  // asking every caller of a machine-global route to know which machine that
  // is - the same reasoning as `routeSession` above. The Profile dialog's
  // keys are deliberately not among these routes - they pass `local: true`
  // instead, see `CredentialSection.tsx` and `api.ts` (#139) - so setting
  // this has no effect on them.
  const watchedRow = rows.find((r) => r.id === watching) ?? null;
  useEffect(() => {
    setActiveMachine(watchedRow?.machine && remote.uid ? { uid: remote.uid, machineId: watchedRow.machine.id } : null);
  }, [watchedRow, remote.uid]);

  const { machines, localId, localMachine, mirrored, uid, wakingMachines, degradedMachines } = remote;
  const workstations = useMemo((): Workstation[] => {
    const now = Date.now();
    const list: Workstation[] = [];
    // The page's own daemon answers over the socket, so whether that is up is
    // a better account of it than its own heartbeat.
    if (local.live !== null || localId !== null) {
      list.push({
        id: localId, name: localMachine?.name ?? "This computer", here: true,
        state: local.live === false ? "asleep" : "awake",
        lastSeen: localMachine?.lastSeen ?? null,
        platform: localMachine?.platform ?? "", version: localMachine?.version ?? "",
        slow: false, ref: null,
      });
    }
    const waking = new Set(wakingMachines.map((m) => m.id));
    const slow = new Set(degradedMachines.map((m) => m.id));
    for (const m of uid === null ? [] : machines) {
      list.push({
        id: m.id, name: m.name, here: false,
        state: machineIsAsleep(m, now) ? "asleep" : mirrored.has(m.id) ? "awake" : waking.has(m.id) ? "waking" : "quiet",
        lastSeen: m.lastSeen, platform: m.platform, version: m.version,
        slow: slow.has(m.id), ref: { uid: uid!, machineId: m.id }, host: m.host,
      });
    }
    // The ones you can use above the ones you cannot.
    return list.sort((a, b) => Number(a.state === "asleep") - Number(b.state === "asleep"));
  }, [local.live, localId, localMachine, machines, mirrored, uid, wakingMachines, degradedMachines]);

  return {
    rows,
    workstations,
    live: local.live,
    wakingMachines: remote.wakingMachines,
    degradedMachines: remote.degradedMachines,
    activeMachineName: watchedRow?.machine?.name ?? null,
    newIds,
    pinnedKeyNotice: local.pinnedKeyNotice,
    selfUpdate: local.selfUpdate,
  };
}
