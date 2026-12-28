import type { FirestoreClient } from "./firestore-rest.js";
import { decode, encode } from "../../shared/remote-codec.js";
import { sessionIdIn } from "../../shared/remote-paths.js";
import { isLoopbackOnlyPath } from "../loopback-only.js";
import { isRelayable, relayTarget } from "./relay-routes.js";
import type { RosterRow } from "../../shared/types.js";
import { relayThreadText } from "./relay-thread.js";

/** `/users/{uid}/machines/{machineId}/commands/{id}` - a phone's request to
 * this machine's own HTTP server. `/results/{id}` is the daemon's answer to
 * exactly that id. See "Things you do" in the design. */
export interface CommandDoc {
  method: string;
  path: string;
  /** Encoded - see `remote-codec.ts`. Empty string for a body-less request. */
  body: string;
  at: number;
}

export interface ResultDoc {
  status: number;
  contentType: string;
  /** Encoded response text - JSON for an API route, HTML for an artifact. */
  body: string;
}

export function commandsPath(uid: string, machineId: string): string {
  return `users/${uid}/machines/${machineId}/commands`;
}

export function resultPath(uid: string, machineId: string, id: string): string {
  return `users/${uid}/machines/${machineId}/results/${id}`;
}

/** How old a command may be and still run (#238): a daemon that was not
 * listening must not carry it out hours later. A message from another machine
 * is given up on after 20 seconds, so it gets little; the rest get longer
 * because a phone's clock may be off. */
export const PEER_COMMAND_MAX_AGE_MS = 2 * 60_000;
export const COMMAND_MAX_AGE_MS = 10 * 60_000;

/** An error answer to show for a command that was not run, or null. One that
 * does not say when it was sent counts as too old. */
function expired(data: Record<string, unknown>, pathname: string, now: number): ResultDoc | null {
  const limit = pathname === "/api/peers/inbox" ? PEER_COMMAND_MAX_AGE_MS : COMMAND_MAX_AGE_MS;
  if (now - Number(data.at) <= limit) return null;
  const error = `this waited too long to be run (over ${limit / 60_000} minutes), so it was not. `
    + "Send it again; if this keeps happening, check the sending device's clock.";
  return { status: 408, contentType: "application/json", body: encode(JSON.stringify({ error })) };
}

export interface RunnerHooks {
  now?: () => number;
  /** Carries out the writing of one result, so the caller can wait for it,
   * note it, or drop it once remote is off. */
  writeResult?: (path: string, write: () => Promise<void>) => Promise<void>;
}

/** What runs a command once it has been let through: the daemon's own HTTP
 * server, on loopback, with its own token - never the registry directly. See
 * "Routing back through the daemon's own HTTP server" in the design. */
export type LocalCaller = (
  method: string, path: string, body: unknown,
) => Promise<{ status: number; contentType: string; text: string }>;

/**
 * One pass over every pending command: refuse what names a session that is
 * not broadcast or a route not in `relay-routes.ts`, run everything else
 * against the daemon's own server, write
 * the answer, and delete the command - the "2 writes, 2 reads, 2 deletes" per
 * action the design costs, split as: this reads and deletes the command (the
 * phone already paid the write to create it) and writes the result (the
 * phone deletes it once read, see `api.ts`).
 *
 * Returns how many Firestore writes this pass made, so the caller can charge
 * the write budget without this module needing to know about it.
 */
const inFlightCommands = new Set<string>();

/**
 * Commands already answered, by key, with when - owned by the caller (one
 * per bridge) and passed in. A listener's cache can still
 * hold a command for a moment after this daemon deleted it - the delete has
 * to travel to Firestore and back as a change before the cache forgets it -
 * and a tick in that window must not run the same action twice. Kept for a
 * few minutes, far longer than that round trip, then forgotten.
 */
const DONE_TTL_MS = 5 * 60_000;

function forgetOldDone(done: Map<string, number>, now: number): void {
  for (const [key, at] of done) {
    if (now - at > DONE_TTL_MS) done.delete(key);
  }
}

export async function runPendingCommands(
  client: FirestoreClient,
  uid: string,
  machineId: string,
  broadcastRows: RosterRow[],
  callLocal: LocalCaller,
  /** The pending commands, when a listener already has them - skips the
   * `list` read that polling has to pay for. */
  known?: Array<{ id: string; data: Record<string, unknown> }>,
  doneCommands: Map<string, number> = new Map(),
  { now = Date.now, writeResult = (_path, write) => write() }: RunnerHooks = {},
): Promise<number> {
  const broadcast = new Set(broadcastRows.map((r) => r.id));
  const pending = known ?? await client.list(commandsPath(uid, machineId));
  forgetOldDone(doneCommands, Date.now());

  const settled = await Promise.allSettled(pending.map(async ({ id, data }) => {
    const key = `${uid}/${machineId}/${id}`;
    if (inFlightCommands.has(key) || doneCommands.has(key)) return 0;
    inFlightCommands.add(key);
    try {
      const method = String(data.method ?? "GET");
      const path = String(data.path ?? "");
      const bodyText = typeof data.body === "string" ? data.body : "";

      const target = relayTarget(path);
      const namedSession = target ? sessionIdIn(target.pathname) : null;
      const tooOld = target ? expired(data, target.pathname, now()) : null;
      let result: ResultDoc;
      if (target === null) {
        result = refused("a remote cockpit may not do that");
      } else if (tooOld) {
        result = tooOld;
      } else if (isLoopbackOnlyPath(target.pathname)) {
        // `callLocal` reaches the server over loopback, so the server's own
        // check would let this through and the key would land in Firestore.
        result = refused("only a program on this machine may do that");
      } else if (namedSession !== null && !broadcast.has(namedSession)) {
        result = refused("this specialist is not broadcast");
      } else if (!isRelayable(method, target.pathname)) {
        result = refused("a remote cockpit may not do that");
      } else {
        result = await run(callLocal, method, target, bodyText, broadcast);
      }

      await Promise.all([
        writeResult(resultPath(uid, machineId, id), () => (
          client.set(resultPath(uid, machineId, id), result as unknown as Record<string, string | number>)
        )),
        client.remove(`${commandsPath(uid, machineId)}/${id}`),
      ]);
      doneCommands.set(key, Date.now());
      return 1;
    } finally {
      inFlightCommands.delete(key);
    }
  }));

  // Settled rather than all-or-nothing: one command whose result could not
  // be written must not hide the writes the others did make from the budget.
  // The first failure is still thrown so the bridge reports Firestore as
  // unreachable, and that command stays in place for the next pass.
  let writes = 0;
  let failure: unknown = null;
  for (const outcome of settled) {
    if (outcome.status === "fulfilled") writes += outcome.value;
    else failure ??= outcome.reason;
  }
  if (failure !== null) throw Object.assign(failure as object, { writesBeforeFailure: writes });
  return writes;
}

/** Encoded text, like a served answer: the cockpit cannot read anything else. */
function refused(error: string): ResultDoc {
  return { status: 403, contentType: "application/json", body: encode(JSON.stringify({ error })) };
}

/**
 * What a permitted route may not say in its body: a path names one specialist,
 * and these reach others (#242, #250). Answers the body to run, or why not.
 */
function checkBody(
  pathname: string, body: unknown, broadcast: ReadonlySet<string>,
): { body: unknown } | { error: string } {
  const fields = (body ?? {}) as { to?: unknown; createdBy?: unknown; from?: unknown; broadcast?: unknown };
  const unshared = { error: "this specialist is not broadcast" };
  // Who opened a new tab is where its answers go.
  if (pathname === "/api/sessions" && typeof fields.createdBy === "string") {
    return broadcast.has(fields.createdBy) ? { body } : unshared;
  }
  if (SHARE_ROUTE.test(pathname) && Array.isArray(fields.to) && fields.to.length > 0) {
    // Read as the route reads them, so what is checked is what is sent to.
    const to = fields.to.map(String).filter((id) => broadcast.has(id));
    return to.length > 0 ? { body: { ...fields, to } } : unshared;
  }
  // Refused, not stripped: without `from` the text would count as the developer's.
  if (MESSAGE_ROUTE.test(pathname) && fields.from !== undefined) {
    return { error: "a remote cockpit may not say who a message is from" };
  }
  // Turning sharing on also shares the tabs this one opened.
  if (BROADCAST_ROUTE.test(pathname) && fields.broadcast !== false) {
    return { error: "a remote cockpit may only turn sharing off" };
  }
  return { body };
}

async function run(
  callLocal: LocalCaller, method: string, { pathname, search }: { pathname: string; search: string }, bodyText: string,
  broadcast: ReadonlySet<string>,
): Promise<ResultDoc> {
  // Neither failure here is Firestore's, so neither is worth a retry: a body
  // that will not parse never will, and a local call that threw would throw
  // again on the next tick - leaving the command in place to be retried
  // forever while the phone waits out its full timeout. Answer instead.
  let body: unknown;
  try {
    body = bodyText === "" ? undefined : decode(bodyText);
  } catch {
    return { status: 400, contentType: "application/json", body: encode(JSON.stringify({ error: "the command body was not valid" })) };
  }
  const checked = checkBody(pathname, body, broadcast);
  if ("error" in checked) return refused(checked.error);
  let answer: Awaited<ReturnType<LocalCaller>>;
  try {
    answer = await callLocal(method, pathname + search, checked.body);
  } catch (error) {
    return {
      status: 502,
      contentType: "application/json",
      body: encode(JSON.stringify({ error: `the daemon could not handle that: ${error instanceof Error ? error.message : String(error)}` })),
    };
  }
  const { status, contentType, text } = answer;
  const relayed = status === 200 && method === "GET" && THREAD_ROUTE.test(pathname) ? relayThreadText(text) : text;
  const encoded = encode(relayed);
  // Firestore refuses a field this size, and a refused write leaves the
  // command in place to be retried - forever, with the phone waiting on it.
  // An answer that says so is better than one that never comes.
  if (Buffer.byteLength(encoded) > MAX_RESULT_BYTES) {
    return { status: 413, contentType: "application/json", body: encode(JSON.stringify({ error: "too large to send to a remote cockpit; open it on the machine" })) };
  }
  return { status, contentType, body: encoded };
}

const THREAD_ROUTE = /^\/api\/sessions\/[^/]+\/thread$/;
const SHARE_ROUTE = /^\/api\/sessions\/[^/]+\/share$/;
const MESSAGE_ROUTE = /^\/api\/sessions\/[^/]+\/message$/;
const BROADCAST_ROUTE = /^\/api\/sessions\/[^/]+\/broadcast$/;

/** Under Firestore's 1,048,487-byte field limit, with room for the rest of
 * the document. */
const MAX_RESULT_BYTES = 1_000_000;
