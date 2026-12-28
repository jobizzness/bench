import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { RosterRow, SessionStatus } from "../../shared/types.js";
import { decode, encode } from "../../shared/remote-codec.js";
import { cleanName, peerAddress, quoted } from "../../shared/sender.js";
import { slugify } from "../../shared/slug.js";
import type { PeerMachine, PeerTab } from "../../shared/peers.js";
import type { FirestoreClient } from "./firestore-rest.js";
import { commandsPath, resultPath } from "./command-runner.js";
import { MACHINE_STALE_MS } from "./machine.js";
import { PeerLog } from "./peer-log.js";

/**
 * Specialists on the developer's different machines messaging each other
 * (#231).
 *
 * The sending daemon leaves a command for the other machine, exactly as a
 * phone does, and reads the answer - so nothing new is stored and no new
 * Firestore rule is needed. Everything that decides whether a message may be
 * delivered is checked again by the machine receiving it (`receive`): the
 * sender's word is only ever a request.
 *
 * What this does not do is defend one machine from another that has been
 * taken over. They all sign in as the same account, and the relay already
 * lets any of them run any command on any other.
 */

/** Longest message, in bytes. A brief belongs in the repository. */
export const PEER_TEXT_MAX_BYTES = 16 * 1024;
/** Most messages one tab takes from other machines in an hour. Two agents
 * thanking each other is a loop that spends money until something stops it. */
export const PEER_MESSAGES_PER_HOUR = 30;
/** And most that one machine may send here in an hour, over all the tabs. */
export const PEER_MESSAGES_PER_MACHINE_HOUR = 60;

/** Every status there is, kept whole by the type. */
const STATUSES: Record<SessionStatus, true> = {
  provisioning: true, provisioning_failed: true, working: true, awaiting_decision: true,
  awaiting_dispatch: true, crashed: true, done: true,
};
/** No spaces, so another machine cannot put a sentence where its model goes. */
const MODEL_SHAPE = /^~?[a-z0-9][\w.:/-]{0,99}$/i;

/** An id that ends up inside a Firestore path, so it must stay one segment. */
const ID = /^[\w-]{1,64}$/;
const id = z.string().regex(ID);

const inboxSchema = z.object({
  from: z.object({ id, label: z.string().min(1).max(200) }),
  machine: z.object({ id }),
  to: z.string().min(1).max(200),
  text: z.string(),
  messageId: id,
  project: z.string().min(1).max(500),
});

const tellSchema = z.object({
  from: id,
  to: z.string().min(1).max(200),
  machine: z.string().min(1).max(200),
  text: z.string(),
  messageId: id,
});

/** A refusal with a sentence the sender can act on. */
export class PeerRefused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface PeerRegistry {
  list(): RosterRow[];
  sendFromPeer(
    id: string, text: string,
    from: { id: string; label: string; machine: { id: string; name: string } },
    messageId: string,
  ): "sent" | "duplicate" | "not-shared" | "undispatched" | "not-running";
  recordSentAway(fromId: string, to: { id: string; label: string }, text: string): void;
}

export interface PeerLinkOptions {
  /** Bench's home, where the hour's messages are noted - see `PeerLog`. */
  home: string;
  /** The signed-in account and this machine's id in it. Null with remote off. */
  account: () => { client: FirestoreClient; uid: string; machineId: string } | null;
  /** The developer's switch on this machine - see `peerMessages`. */
  enabled: () => boolean;
  registry: PeerRegistry;
  projectKey: (project: string) => Promise<string | null>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long a message waits for the other machine's answer. */
  tellTimeoutMs?: number;
  /** The same for listing, which asks every machine at once. */
  listTimeoutMs?: number;
}

const SWITCH = 'Settings, "Let shared specialists talk to my other machines"';

type Answer = { status: number; body: any };
type Machine = { id: string; name: string; lastSeen: number };

export class PeerLink {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** What other machines got through here in the last hour. */
  private readonly received: PeerLog;

  constructor(private readonly opts: PeerLinkOptions) {
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.received = new PeerLog(opts.home, this.now);
  }

  // ---- This machine's own specialists, asking to reach another machine ----

  /** Every other machine, with the shared tabs on it that work on the same
   * project as `from` - or why it could not say. */
  async roster(from: string): Promise<PeerMachine[]> {
    const { account, project } = await this.sender(from);
    const machines = await this.machines(account);
    return Promise.all(machines.map(async (machine): Promise<PeerMachine> => {
      const base = { id: machine.id, name: machine.name };
      if (!this.awake(machine)) return { ...base, tabs: [], note: "asleep" };
      const answer = await this.ask(
        account, machine, "GET", `/api/peers/tabs?project=${encodeURIComponent(project)}`, undefined,
        this.opts.listTimeoutMs ?? 10_000,
      );
      if (!answer) return { ...base, tabs: [], note: "did not answer - nothing may be shared there" };
      if (answer.status !== 200) return { ...base, tabs: [], note: refusal(answer) };
      return { ...base, tabs: readTabs(answer.body?.tabs, addressable(machine, machines)) };
    }));
  }

  /** Send one message. Resolves once the other machine has taken it. */
  async tell(input: unknown): Promise<{ label: string; machine: string }> {
    const parsed = tellSchema.safeParse(input);
    if (!parsed.success) throw new PeerRefused(400, "that is not a message for another machine");
    const { from, to, machine: wanted, messageId } = parsed.data;
    const text = checkText(parsed.data.text);
    const { account, project, row } = await this.sender(from);

    const machine = pickMachine(await this.machines(account), wanted);
    if (!this.awake(machine)) {
      throw new PeerRefused(503, `${machine.name} is asleep or its Bench is not running. Nothing was sent.`);
    }
    const answer = await this.ask(account, machine, "POST", "/api/peers/inbox", {
      from: { id: from, label: row.label }, machine: { id: account.machineId }, to, text, messageId, project,
    }, this.opts.tellTimeoutMs ?? 20_000);
    if (!answer) {
      throw new PeerRefused(504, `${machine.name} did not answer in time, so the message was probably not delivered. `
        + "It only listens while something on it is shared.");
    }
    if (answer.status !== 200) throw new PeerRefused(answer.status, `${machine.name}: ${refusal(answer)}`);

    const label = cleanName(String(answer.body?.label ?? to), to);
    this.opts.registry.recordSentAway(from, { id: `${machine.id}/${String(answer.body?.id ?? "")}`, label: `${label} · ${machine.name}` }, text);
    return { label, machine: machine.name };
  }

  // ---- Another machine, asking this one ----

  /** The tabs here another machine may message about `project`. */
  async tabs(project: string): Promise<PeerTab[]> {
    this.mustBeOn();
    return (await this.reachable(project)).map(({ id, label, model, status }) => ({ id, label, model, status }));
  }

  /** Deliver a message from another machine, or say why not. */
  async receive(input: unknown): Promise<{ id: string; label: string; duplicate?: true }> {
    this.mustBeOn();
    const parsed = inboxSchema.safeParse(input);
    if (!parsed.success) throw new PeerRefused(400, "that is not a message from another machine");
    const { from, machine, to, messageId, project } = parsed.data;
    const text = checkText(parsed.data.text);

    const account = this.opts.account();
    if (!account) throw new PeerRefused(503, "remote is off");
    if (machine.id === account.machineId) throw new PeerRefused(400, "that is this machine; use its own roster");
    // Its name is the account's record of it, never what the message says.
    const doc = await account.client.get(`users/${account.uid}/machines/${machine.id}`);
    if (!doc) throw new PeerRefused(403, "it does not know the machine this came from");

    const target = pickTab(await this.reachable(project), to);
    // No await from here to `add`, or messages arriving together all pass.
    const recent = this.received.lastHour();
    // A repeat is answered as one before the limits, which it does not count against.
    if (recent.some((m) => m.tab === target.id && m.machine === machine.id && m.messageId === messageId)) {
      return { id: target.id, label: target.label, duplicate: true };
    }
    if (recent.filter((m) => m.tab === target.id).length >= PEER_MESSAGES_PER_HOUR) {
      throw new PeerRefused(429, `${target.label} has had ${PEER_MESSAGES_PER_HOUR} messages from other machines this hour. `
        + "Stop, and tell the developer.");
    }
    if (recent.filter((m) => m.machine === machine.id).length >= PEER_MESSAGES_PER_MACHINE_HOUR) {
      throw new PeerRefused(429, `it has had ${PEER_MESSAGES_PER_MACHINE_HOUR} messages from that machine this hour. `
        + "Stop, and tell the developer.");
    }

    const outcome = this.opts.registry.sendFromPeer(target.id, text, {
      id: from.id,
      label: cleanName(from.label, "a specialist"),
      machine: { id: machine.id, name: cleanName(String(doc.name ?? ""), "another machine") },
    }, messageId);
    if (outcome === "not-shared") throw new PeerRefused(404, `no shared specialist called "${to}" on this project`);
    if (outcome === "undispatched") {
      throw new PeerRefused(409, `${target.label} has not been started by the developer yet, so it cannot be messaged`);
    }
    if (outcome === "not-running") throw new PeerRefused(409, `${target.label} is not running and cannot be brought back`);
    if (outcome === "duplicate") return { id: target.id, label: target.label, duplicate: true };
    this.received.add({ tab: target.id, machine: machine.id, messageId });
    return { id: target.id, label: target.label };
  }

  // ---- Shared by both ----

  private mustBeOn(): void {
    if (!this.opts.enabled()) {
      throw new PeerRefused(403, `messages between machines are off there. The developer turns them on in ${SWITCH}`);
    }
  }

  /** The specialist asking, once it is one that may. */
  private async sender(from: string) {
    if (!this.opts.enabled()) {
      throw new PeerRefused(403, `messages between machines are off here. The developer turns them on in ${SWITCH}.`);
    }
    const account = this.opts.account();
    if (!account) throw new PeerRefused(409, "remote is off on this machine, so it cannot reach the others. The developer turns it on in Settings.");
    const row = this.opts.registry.list().find((r) => r.id === from);
    if (!row) throw new PeerRefused(404, "only a specialist on this bench can message another machine");
    if (!row.broadcast) {
      throw new PeerRefused(403, "you are not shared, so nothing you say may leave this machine. The developer shares a specialist from the cockpit.");
    }
    const project = await this.opts.projectKey(row.project);
    if (!project) throw new PeerRefused(409, "this project has no git origin, so there is no telling which project it is on another machine");
    return { account, row, project };
  }

  /** Shared tabs here whose checkout came from the same place. */
  private async reachable(project: string): Promise<RosterRow[]> {
    const shared = this.opts.registry.list().filter((row) => row.broadcast);
    const keys = new Map<string, Promise<string | null>>();
    for (const row of shared) {
      if (!keys.has(row.project)) keys.set(row.project, this.opts.projectKey(row.project));
    }
    const matches = await Promise.all(shared.map(async (row) => (await keys.get(row.project)) === project));
    return shared.filter((_, i) => matches[i]);
  }

  private async machines(account: { client: FirestoreClient; uid: string; machineId: string }): Promise<Machine[]> {
    const docs = await account.client.list(`users/${account.uid}/machines`);
    return docs
      .filter((doc) => doc.id !== account.machineId && ID.test(doc.id))
      .map(({ id: machineId, data }) => ({
        id: machineId, name: cleanName(String(data.name ?? ""), machineId), lastSeen: Number(data.lastSeen ?? 0),
      }));
  }

  private awake(machine: Machine): boolean {
    return this.now() - machine.lastSeen < MACHINE_STALE_MS;
  }

  /** One command to another machine and its answer, or null if none came.
   * On the way out nothing is left behind: a command nobody took is
   * withdrawn, so it cannot be delivered hours later. */
  private async ask(
    account: { client: FirestoreClient; uid: string }, machine: Machine,
    method: string, path: string, body: unknown, timeoutMs: number,
  ): Promise<Answer | null> {
    const { client, uid } = account;
    const commandId = randomUUID();
    const command = `${commandsPath(uid, machine.id)}/${commandId}`;
    const result = resultPath(uid, machine.id, commandId);
    await client.set(command, { method, path, body: body === undefined ? "" : encode(body), at: this.now() });

    const giveUpAt = this.now() + timeoutMs;
    for (let wait = 300; this.now() < giveUpAt; wait = Math.min(wait * 1.5, 2_000)) {
      await this.sleep(wait);
      // A failed read is a missed look, not a missing answer.
      const doc = await client.get(result).catch(() => null);
      if (!doc) continue;
      void client.remove(result).catch(() => {});
      return readAnswer(doc);
    }

    await client.remove(command).catch(() => {});
    // It may have been taken in the moment before it was withdrawn.
    const late = await client.get(result).catch(() => null);
    if (late) {
      void client.remove(result).catch(() => {});
      return readAnswer(late);
    }
    const sweep = setTimeout(() => { void client.remove(result).catch(() => {}); }, 60_000);
    sweep.unref?.();
    return null;
  }
}

function checkText(raw: string): string {
  // Terminal escapes and other control characters say nothing to an agent.
  const text = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  if (text === "") throw new PeerRefused(400, "there is nothing in that message");
  if (Buffer.byteLength(text) > PEER_TEXT_MAX_BYTES) {
    throw new PeerRefused(413, "that message is over 16 KB. Commit the long part to the repository and point at it.");
  }
  return text;
}

/** The runner wraps a served answer as encoded text, and its own refusals as
 * an encoded object; this reads both. */
function readAnswer(doc: Record<string, unknown>): Answer {
  let body: unknown = {};
  try {
    body = decode(String(doc.body ?? "null"));
    if (typeof body === "string") body = JSON.parse(body);
  } catch {
    body = {};
  }
  return { status: Number(doc.status ?? 502), body: body ?? {} };
}

function refusal(answer: Answer): string {
  // A daemon from before this existed has no such route.
  if (answer.status === 404 && (answer.body?.error ?? "not found") === "not found") return "runs an older Bench that cannot do this yet";
  const said = cleanName(String(answer.body?.error ?? ""), "", 300);
  return said ? `refused, in that machine's words: ${quoted(said)}` : `refused (${answer.status})`;
}

/** What another machine says is on it, checked before any of it is printed. */
function readTabs(raw: unknown, machine: { id: string; name: string }): PeerTab[] {
  const tabs = (Array.isArray(raw) ? raw : [])
    .filter((tab) => ID.test(String(tab?.id ?? "")))
    .slice(0, 200)
    .map((tab) => ({
      id: String(tab.id),
      label: cleanName(String(tab.label ?? ""), "a specialist"),
      model: MODEL_SHAPE.test(String(tab.model)) ? String(tab.model) : "?",
      status: Object.hasOwn(STATUSES, String(tab.status)) ? String(tab.status) : "?",
    }));
  return tabs.map((tab) => {
    const twins = tabs.filter((other) => slugify(other.label) === slugify(tab.label));
    return { ...tab, address: peerAddress(twins.length > 1 ? { id: tab.id, label: "" } : tab, machine) };
  });
}

/** Two machines with one name are told apart by id. */
function addressable(machine: Machine, all: Machine[]): { id: string; name: string } {
  const twins = all.filter((m) => slugify(m.name) === slugify(machine.name));
  return { id: machine.id, name: twins.length > 1 ? "" : machine.name };
}

function pickMachine(machines: Machine[], wanted: string): Machine {
  const byId = machines.find((m) => m.id === wanted);
  if (byId) return byId;
  const named = machines.filter((m) => slugify(m.name) === slugify(wanted));
  if (named.length === 1) return named[0];
  if (named.length > 1) {
    throw new PeerRefused(409, `more than one machine is called "${wanted}". Use its id: ${named.map((m) => m.id).join(", ")}`);
  }
  const known = machines.map((m) => m.name).join(", ") || "none";
  throw new PeerRefused(404, `no other machine called "${wanted}". Others on this account: ${known}.`);
}

function pickTab(rows: RosterRow[], wanted: string): RosterRow {
  const byId = rows.find((r) => r.id === wanted);
  if (byId) return byId;
  const exact = rows.filter((r) => r.label === wanted);
  const found = exact.length > 0 ? exact : rows.filter((r) => slugify(r.label) === slugify(wanted));
  if (found.length === 1) return found[0];
  if (found.length > 1) throw new PeerRefused(409, `more than one shared specialist is called "${wanted}". Use its id.`);
  throw new PeerRefused(404, `no shared specialist called "${wanted}" on this project`);
}
