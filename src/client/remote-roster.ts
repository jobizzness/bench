import {
  collection, deleteDoc, doc, getDocs, onSnapshot, type Firestore, type Unsubscribe,
} from "firebase/firestore";
import { decode } from "../shared/remote-codec.js";
import type { RosterRow } from "../shared/types.js";

/** A daemon that has not touched `lastSeen` in this long is asleep - twice
 * the daemon's own heartbeat interval (`HEARTBEAT_MS` in `controller.ts`),
 * so one missed beat is not mistaken for gone. */
const MACHINE_ASLEEP_MS = 3 * 60_000;

export interface RemoteMachine {
  id: string;
  name: string;
  lastSeen: number;
  /** What its daemon says it runs on, and which Bench it is. Empty on a
   * document that predates either. */
  platform: string;
  version: string;
  /** The OS hostname, which `matchHostname` in a power entry names. Empty on
   * a document that predates #213. */
  host: string;
}

/**
 * `/users/{uid}/machines` - every laptop signed into this account, whether
 * or not this page's own daemon is one of them. The merged roster in
 * `useRoster.ts` subscribes to every machine's `mirror/roster` in turn; this
 * is only the list of which machines exist.
 */
export function watchMachines(
  db: Firestore, uid: string, onChange: (machines: RemoteMachine[]) => void,
): Unsubscribe {
  return onSnapshot(collection(db, `users/${uid}/machines`), (snapshot) => {
    onChange(snapshot.docs.map((d) => ({
      id: d.id,
      name: String(d.data().name ?? d.id),
      lastSeen: Number(d.data().lastSeen ?? 0),
      platform: String(d.data().platform ?? ""),
      version: String(d.data().version ?? ""),
      host: String(d.data().host ?? ""),
    })));
  });
}

/** A machine's mirrored roster, and whether that machine says it is
 * spending its write budget faster than it would like - see "The write
 * budget" in the design and `write-budget.ts`. */
export interface MachineRoster {
  rows: RosterRow[];
  degraded: boolean;
}

/**
 * One machine's mirrored roster - broadcast specialists only, exactly as
 * that machine's own daemon chose to publish them. Null while there is
 * nothing mirrored (no viewer, or nothing broadcast), which is the normal
 * resting state and not an error.
 */
export function watchMachineRoster(
  db: Firestore, uid: string, machineId: string, onChange: (roster: MachineRoster | null) => void,
): Unsubscribe {
  return onSnapshot(doc(db, `users/${uid}/machines/${machineId}/mirror/roster`), (snapshot) => {
    if (!snapshot.exists()) { onChange(null); return; }
    const data = snapshot.data();
    onChange({
      rows: decode<RosterRow[]>(String(data.payload ?? "[]")),
      degraded: Number(data.degraded ?? 0) === 1,
    });
  });
}

export function machineIsAsleep(machine: RemoteMachine, now: number): boolean {
  return now - machine.lastSeen > MACHINE_ASLEEP_MS;
}

/**
 * Which machine each mirrored session belongs to: one owner per session id,
 * the machine with the freshest `lastSeen` when more than one mirrors it.
 *
 * Two machines carrying the same session is never two specialists - it is
 * one laptop that minted a new machine id and left its old document (and
 * that document's `mirror/roster`) behind on the account (#213). Rendering
 * both shows every specialist twice, and a heartbeat sent to the dead one
 * goes nowhere. Only machines still in `machines` count, matching what the
 * merged roster draws.
 */
export function sessionOwners(
  byMachine: ReadonlyMap<string, MachineRoster>, machines: readonly RemoteMachine[],
): Map<string, RemoteMachine> {
  const owners = new Map<string, RemoteMachine>();
  for (const [machineId, roster] of byMachine) {
    const machine = machines.find((m) => m.id === machineId);
    if (!machine) continue;
    for (const row of roster.rows) {
      const current = owners.get(row.id);
      if (!current || machine.lastSeen > current.lastSeen) owners.set(row.id, machine);
    }
  }
  return owners;
}

/** Every machine's mirrored rows as one list, each session once - from the
 * machine `sessionOwners` picks - and tagged with that machine. */
export function mergeMachineRosters(
  byMachine: ReadonlyMap<string, MachineRoster>, machines: readonly RemoteMachine[], now: number,
): RosterRow[] {
  const owners = sessionOwners(byMachine, machines);
  const flat: RosterRow[] = [];
  for (const [machineId, roster] of byMachine) {
    for (const row of roster.rows) {
      const machine = owners.get(row.id);
      if (machine?.id !== machineId) continue;
      flat.push({ ...row, machine: { id: machine.id, name: machine.name, asleep: machineIsAsleep(machine, now) } });
    }
  }
  return flat;
}

/** What a session's detail mirror carries - see `mirror-writer.ts`'s
 * `readDetail`. Everything else a session's row needs (`activity`,
 * `latestReportSeq`) is already on the roster row itself. */
export interface SessionMirror {
  thread: unknown;
  plan: unknown;
}

/**
 * `mirror/{sessionId}` - the one document a relayed session's live plan (and
 * thread) come from instead of a poll. Only ever populated while some viewer
 * has this session open (see "Presence gates the mirror" in the design), so
 * `null` is the ordinary state for a session nobody on any device is
 * currently looking at, not an error.
 */
export function watchSessionMirror(
  db: Firestore, uid: string, machineId: string, sessionId: string, onChange: (detail: SessionMirror | null) => void,
): Unsubscribe {
  return onSnapshot(doc(db, `users/${uid}/machines/${machineId}/mirror/${sessionId}`), (snapshot) => {
    if (!snapshot.exists()) { onChange(null); return; }
    onChange(decode<SessionMirror>(String(snapshot.data().payload ?? "null")));
  });
}

/**
 * Takes a machine off the account's list, with what it left behind.
 *
 * Firestore does not cascade a delete, and a `mirror/roster` that outlives
 * its machine is what drew every specialist twice in #213 - so the children
 * go first and the machine's own document last, or a delete that fails half
 * way leaves something nobody can see any more to finish removing. A daemon
 * that is running again writes its document back on its next heartbeat, so
 * this forgets a machine rather than banning it.
 */
export async function forgetMachine(db: Firestore, uid: string, machineId: string): Promise<void> {
  const base = `users/${uid}/machines/${machineId}`;
  for (const name of ["mirror", "presence", "commands", "results", "notify", "power"]) {
    const found = await getDocs(collection(db, `${base}/${name}`));
    await Promise.all(found.docs.map((d) => deleteDoc(d.ref)));
  }
  await deleteDoc(doc(db, base));
}
