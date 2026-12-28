import type { FirestoreClient } from "./firestore-rest.js";

/** `/users/{uid}/machines/{machineId}` - one document per laptop, as long as
 * remote is on. See "More than one machine" in the design. */
export interface MachineDoc {
  name: string;
  platform: string;
  version: string;
  lastSeen: number;
  /** The OS hostname, kept apart from `name` because a rename changes that
   * one. What `removeStaleTwins` recognises this laptop's own old documents
   * by. Absent on documents written before #213. */
  host?: string;
}

/** Older than this and a machine document's daemon is not running - the
 * cockpit's own asleep threshold (`MACHINE_ASLEEP_MS` in
 * `client/remote-roster.ts`), twice the daemon heartbeat. */
export const MACHINE_STALE_MS = 3 * 60_000;

function machinePath(uid: string, machineId: string): string {
  return `users/${uid}/machines/${machineId}`;
}

/** Written once on connect, and again on every heartbeat and rename - `set`
 * is a Firestore merge-free overwrite of the whole document, which is fine
 * here because the daemon is the only writer of its own machine document. */
export async function registerMachine(
  client: FirestoreClient,
  uid: string,
  machineId: string,
  doc: MachineDoc,
): Promise<void> {
  await client.set(machinePath(uid, machineId), doc as unknown as Record<string, string | number>);
}

/** Advances `lastSeen` so the cockpit can tell an active machine from one
 * that has gone quiet, without touching the name a developer may have typed. */
export async function heartbeat(
  client: FirestoreClient,
  uid: string,
  machineId: string,
  name: string,
  platform: string,
  version: string,
  host?: string,
): Promise<void> {
  await registerMachine(client, uid, machineId, {
    name, platform, version, lastSeen: Date.now(), ...(host === undefined ? {} : { host }),
  });
}

export async function deregisterMachine(client: FirestoreClient, uid: string, machineId: string): Promise<void> {
  await client.remove(machinePath(uid, machineId));
}

/**
 * A machine document and everything this codebase writes under it. Firestore
 * does not cascade a delete to subcollections, and a `mirror/roster` left
 * behind is exactly what drew every specialist twice in #213.
 */
export async function removeMachine(client: FirestoreClient, uid: string, machineId: string): Promise<void> {
  const base = machinePath(uid, machineId);
  await client.remove(`${base}/presence/state`);
  // In parallel: `bench remote off` waits on this.
  await Promise.all(["commands", "results", "mirror", "notify", "power"].map(async (sub) => {
    const docs = await client.list(`${base}/${sub}`);
    await Promise.all(docs.map(({ id }) => client.remove(`${base}/${sub}/${id}`)));
  }));
  await client.remove(base);
}

/**
 * Delete this laptop's own earlier machine documents: same host, same
 * platform, a different id, and quiet for longer than a running daemon ever
 * is. A daemon mints a new id whenever its identity file is missing or names
 * another account, and nothing else ever removes the old document (#213).
 *
 * Documents from before `host` existed are matched by `name`, which is the
 * hostname unless someone renamed the machine. The staleness check is what
 * keeps a second, live laptop that happens to share the hostname safe; one
 * that shares it and is asleep loses its document until its next heartbeat
 * writes it back. Returns the ids it removed.
 */
export async function removeStaleTwins(
  client: FirestoreClient,
  uid: string,
  self: { machineId: string; host: string; platform: string },
  now: number = Date.now(),
): Promise<string[]> {
  const docs = await client.list(`users/${uid}/machines`);
  const twins = docs.filter(({ id, data }) =>
    id !== self.machineId
    && (data.host ?? data.name) === self.host
    && data.platform === self.platform
    && now - Number(data.lastSeen ?? 0) > MACHINE_STALE_MS);
  for (const { id } of twins) await removeMachine(client, uid, id);
  return twins.map(({ id }) => id);
}
