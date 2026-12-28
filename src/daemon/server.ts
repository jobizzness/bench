import { fetchFiles, filesNote, readFiles, type StorageAuth } from "./files.js";
import { publishBytes, readForPublish } from "./publish.js";
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import type { BenchConfig } from "./config.js";
import { findReport } from "./reports.js";
import { readPlan } from "./plan.js";
import { benchManifest } from "./manifest.js";
import { corsHeaders, isPreflight } from "./cors.js";
import { artifactPage } from "./artifact-page.js";
import { shareMessage } from "./share.js";
import { readThread } from "./thread.js";
import { listProjects } from "./projects.js";
import { houseRules, type Settings } from "./settings.js";
import { checkKey, type KeyCheck, type LentKey, type ManagedKey } from "./anthropic-key.js";
import { PeerRefused, type PeerLink } from "./remote/peers.js";
import { isLoopbackOnlyPath, isLoopbackPeer } from "./loopback-only.js";
import { checkManaged } from "./managed-keys.js";
import type { TurnShape } from "../shared/cost.js";
import { isRole, type Role } from "../shared/roles.js";
import { checkKey as checkRouterKey, creditSource, handleGeminiProxy, type Listed } from "./gemini.js";
import type { Credit } from "../shared/credit.js";
import type { Total } from "./ledger.js";
import { fetchUsage, usageSource, type Usage } from "./usage.js";
import type { HeadroomProxy } from "./headroom.js";
import { RefIndex } from "./refs.js";
import type { SessionChanges } from "./worktree.js";
import { reviewBrief, reviewLabel } from "./review.js";
import { labelIsUsable } from "../shared/slug.js";
import { DEFAULT_MODEL, isProxied } from "../shared/models.js";
import { antigravityModels } from "./antigravity-models.js";
import { cockpitOrigins, isLoopback } from "./urls.js";
import type { PowerHub } from "./power.js";
import type { RemoteControllerLike } from "./remote/controller.js";
import { REMOTE_OFF as REMOTE_OFF_STATE } from "../shared/remote.js";
import type { EditEvent, FileRef, IntakeAnswer, MessageSender, RosterRow, StoredAttachment } from "../shared/types.js";
import type { SelfUpdateStatus } from "../shared/self-update.js";
import { runSelfUpdate, type UpdateResult } from "./self-update-run.js";
import { askForRestart } from "../cli/restart.js";
import {
  attachmentPath, attachmentProblem, mediaTypeForName, readAttachments, storeAttachments,
  MAX_BODY_BYTES,
} from "./attachments.js";

export interface SessionRegistryLike {
  list(): RosterRow[];
  getSettings(): Settings;
  saveSettings(input: unknown): Promise<Settings>;
  // No reader for the keys themselves beyond the one lent below. They go to
  // the daemon for the CLI's benefit, and a server that cannot ask for them is
  // a server that cannot serve them back.
  setManagedApiKeys(keys: ManagedKey[]): void;
  /** The active key as a specialist would be spawned with it. Served only to
   * a caller on this machine; see `/api/anthropic-keys/active`. */
  lendActiveManagedKey(): LentKey;
  /** A borrower's word that the key it was lent is spent. Rotates only when
   * `id` is still the active key. */
  reportManagedKeyExhausted(id: string, said?: string): LentKey;
  managedApiKeyStates(): Array<Omit<ManagedKey, "key"> & { active: boolean; pinned: boolean }>;
  /** Re-ask the OAuth keys what they have spent, and move off one that has
   * filled its window. Called from the route the profile polls. */
  refreshManagedUsage(fetchUsage: (key: string) => Promise<Usage>): Promise<void>;
  /** The one Anthropic credential to spend, by id, or `null` for no opinion.
   * See `pinnedManagedKeyId` in settings.ts. */
  setPinnedManagedKey(id: string | null): Promise<Settings>;
  /** Said when the pin is not who is actually active - `null` when there is
   * nothing to say. Pushed alongside the roster; see `pinnedKeyNotice` in
   * registry.ts. */
  pinnedKeyNotice(): string | null;
  // The OpenRouter keys. Same rule as above: the states go out, the keys
  // never do.
  setManagedRouterKeys(keys: ManagedKey[]): void;
  managedRouterKeyStates(): Array<Omit<ManagedKey, "key"> & { active: boolean }>;
  /** Every model OpenRouter serves, for the picker. */
  catalogue(): Promise<Listed[]>;
  /** What a new specialist of this role should run on. */
  modelFor(role: Role): string;
  typicalTurn(): Promise<{ shape: TurnShape | null; turns: number }>;
  /** What has been spent, over the whole bench or one project. From the
   * ledger, so it counts specialists that have since been closed. */
  spend(project?: string | null): Promise<Total>;
  get(id: string): {
    reportsDir: string; threadPath: string; alive: boolean; revivable: boolean; model: string;
  } | null;
  /** True when `messageId` has already been seen for this session, so the
   * message was a repeat and nothing was queued for it (#160). */
  send(
    id: string, text: string, from?: string, images?: StoredAttachment[], messageId?: string, as?: MessageSender,
    files?: { refs: FileRef[]; note: string },
  ): boolean;
  /** A message one specialist sent another, copied into the sender's own
   * thread. Optional so test doubles that never relay can leave it out. */
  recordSent?(fromId: string, toId: string, text: string): void;
  /** For the end-of-turn report check. Optional so test doubles can omit it. */
  turnCheck?(id: string): Promise<{ dir: string; edited: string[] } | null>;
  /** What a specialist has changed since its branch started, and the commit
   * that was - see #128. Null when there is no such session. */
  changes(id: string): Promise<SessionChanges | null>;
  /** One of those files as it was at that commit. Null when it cannot be
   * read, which includes a path this refuses to resolve. */
  baseBlob(id: string, path: string): Promise<string | null>;
  close(id: string, opts?: { force?: boolean }): Promise<{ closed: boolean; changes: number; unmergedCommits: number }>;
  stop(id: string): void;
  clearContext(id: string): boolean;
  rename(id: string, label: string): boolean;
  setModel(id: string, model: string): Promise<void>;
  setReasoningEffort(id: string, reasoningEffort: "none" | "low" | "medium" | "high"): Promise<void>;
  setRole(id: string, role: Role): Promise<void>;
  /** See `SessionRegistry.setBroadcast` - carries every sub-agent tab this
   * specialist opened along with it. */
  setBroadcast(id: string, broadcast: boolean): Promise<void>;
  create(input: {
    project: string; label: string; model: string; role?: string; isolated?: boolean; createdBy?: string;
  }): Promise<string>;
  /** Release a tab's held first message. */
  dispatch(id: string): Promise<void>;
  /** Discard a tab's held first message. */
  decline(id: string): void;
  on(event: "roster", listener: () => void): unknown;
  /** A file a specialist has just written. Pushed to whoever is listening and
   * never replayed - see `EditEvent`. */
  on(event: "edit", listener: (edit: EditEvent) => void): unknown;
}

const CLIENT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "client");

/**
 * What the shell is allowed to fetch before it has proved anything.
 *
 * Named one file at a time rather than resolved from the path: this is the
 * one route that turns a URL into a filename, and a table cannot be talked
 * into ".." by anybody. The manifest is deliberately not here - it carries
 * the token, so it lives behind the token, below.
 */
const STATIC: Record<string, string> = {
  "/app.js": "text/javascript; charset=utf-8",
  "/styles.css": "text/css; charset=utf-8",
  "/sw.js": "text/javascript; charset=utf-8",
  "/favicon.svg": "image/svg+xml; charset=utf-8",
  "/icon.svg": "image/svg+xml; charset=utf-8",
  "/icons/icon-192.png": "image/png",
  "/icons/icon-512.png": "image/png",
  "/icons/apple-touch-icon.png": "image/png",
};

/** Reports are untrusted generated HTML: no network, no scripts from elsewhere. */
const REPORT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

function json(res: ServerResponse, status: number, body: unknown, headers?: Record<string, string | number>): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

/**
 * What `readBody` gives back for a request over the cap.
 *
 * A distinct value rather than the usual `{}` so the routes that carry a
 * prompt can say "too big" instead of "text is required", which is what an
 * over-long body used to be reported as. Every other route reads named
 * fields off the body, finds them absent, and refuses exactly as it would
 * for any other malformed request.
 */
const OVERSIZED = Object.freeze({ oversized: true as const });

/**
 * The request body, or `{}` when it is not JSON.
 *
 * Capped since images: this used to buffer whatever it was sent, on every
 * route, with no limit at all.
 */
async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return OVERSIZED;
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return {};
  }
}

/**
 * The images on a request, checked and written to disk, or the reason not to.
 *
 * Shared by the two routes that carry a prompt, because "you cannot send an
 * image to a specialist on Gemini" has to be true of both: the composer's own
 * guard is a courtesy, and `bench tell` does not go through it. Refusing here
 * is what stops the proxy silently dropping the picture - see gemini.ts,
 * which keeps text, tool_use and tool_result blocks and nothing else.
 */
async function acceptAttachments(
  body: any,
  session: { reportsDir: string; model: string },
): Promise<{ images: StoredAttachment[] } | { error: string }> {
  if (body === OVERSIZED) {
    return { error: `that is more than ${Math.round(MAX_BODY_BYTES / 1024 / 1024)} MB of message, which is more than bench will send` };
  }

  const images = readAttachments(body.images);
  if (images === null) return { error: "images is malformed" };
  if (images.length === 0) return { images: [] };

  if (isProxied(session.model)) {
    return {
      error: "this specialist runs on a proxied model, which cannot be sent images."
        + " Switch it to a Claude model first.",
    };
  }

  const problem = attachmentProblem(images);
  if (problem) return { error: problem };

  return { images: await storeAttachments(session.reportsDir, images) };
}

/**
 * Files attached through Firebase Storage (see files.ts): fetched into the
 * specialist's own folder before the turn starts, images among them also
 * handed to the model as images - except on a proxied model, which cannot
 * take images; it still gets every file on disk and by link.
 */
async function acceptFiles(
  body: any,
  session: { reportsDir: string; model: string },
  auth: StorageAuth | null,
): Promise<{ refs: FileRef[]; note: string; images: StoredAttachment[] } | { error: string }> {
  if (body === OVERSIZED) return { refs: [], note: "", images: [] };
  const refs = readFiles(body?.files);
  if (refs === null) return { error: "files is malformed - at most 10, each a path in your Bench attachments under 25 MB" };
  if (refs.length === 0) return { refs, note: "", images: [] };
  const { fetched, images } = await fetchFiles(refs, session.reportsDir, auth);
  const stored = isProxied(session.model) ? [] : await storeAttachments(session.reportsDir, images);
  return { refs, note: filesNote(fetched), images: stored };
}

/** Turns the developer's choice into the message the agent receives. */
export function formatAnswer(optionId: string | undefined, text: string | undefined): string {
  const parts: string[] = [];
  if (optionId) parts.push(`[bench] decision: chose "${optionId}"`);
  if (text && text.trim() !== "") parts.push(text.trim());
  return parts.join("\n") || "[bench] decision: acknowledged";
}

function line(answer: IntakeAnswer): string {
  const chosen = answer.labels.join(", ");
  const said = answer.text?.trim() ?? "";
  // A question can be answered entirely off the menu, in which case the
  // words are the answer rather than a note against one.
  if (chosen === "") return `- ${answer.ask} → ${said === "" ? "—" : `"${said}"`}`;
  return `- ${answer.ask} → ${chosen}${said === "" ? "" : `  — "${said}"`}`;
}

/**
 * An intake comes back as two lists, because the difference matters to the
 * agent: an answer the developer actually chose is evidence, and a default
 * they never looked at is still only the agent's own guess. Collapsing both
 * into "chose x" is what makes an agent over-trust its own assumptions.
 */
export function formatIntake(answers: IntakeAnswer[], text?: string): string {
  const chosen = answers.filter((a) => !a.defaulted);
  const assumed = answers.filter((a) => a.defaulted);

  const parts = ["[bench] intake answers"];
  if (chosen.length) parts.push(["", "Decided by your developer:", ...chosen.map(line)].join("\n"));
  if (assumed.length) {
    parts.push([
      "",
      "Left to your defaults — they were not reviewed, so treat them as your own assumptions:",
      ...assumed.map(line),
    ].join("\n"));
  }
  if (text && text.trim() !== "") parts.push(["", text.trim()].join("\n"));
  return parts.join("\n");
}

/** What every route below answers with when nothing has been wired up to
 * turn remote on - every existing daemon, and every test that does not care
 * about this feature. Same shape as a daemon that has never seen the
 * "Turn on remote" button. */
const REMOTE_OFF: RemoteControllerLike = {
  state: () => REMOTE_OFF_STATE,
  connect: async () => { throw new Error("remote is not configured on this daemon"); },
  disconnect: async () => REMOTE_OFF_STATE,
  renameMachine: async () => { throw new Error("remote is not configured on this daemon"); },
};

/** Rejects anything that is not a well-formed intake answer from the client. */
function readIntakeAnswers(value: unknown): IntakeAnswer[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;

  const answers: IntakeAnswer[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return null;
    const a = raw as Record<string, unknown>;
    if (typeof a.questionId !== "string" || typeof a.ask !== "string") return null;
    if (!Array.isArray(a.labels) || a.labels.some((l) => typeof l !== "string")) return null;
    answers.push({
      questionId: a.questionId,
      ask: a.ask,
      labels: a.labels as string[],
      text: typeof a.text === "string" ? a.text : undefined,
      defaulted: a.defaulted === true,
    });
  }
  return answers;
}

/** The http server, plus the one thing shutting down needs from it. */
export interface BenchServer extends HttpServer {
  /** Drop every connection, so `close()` can actually finish. */
  closeSockets(): void;
}

/**
 * What a review Bench opens itself runs on.
 *
 * `reviewModel` predates roles having models of their own and is still the
 * more specific answer, so a developer who set one keeps it. Otherwise this
 * is simply the reviewer role, and the registry answers for it.
 */
function reviewerModel(registry: SessionRegistryLike): string {
  const settings = registry.getSettings();
  // Optional-chained: a settings file written before roles had models has
  // no table at all, and a review is not the place to find that out.
  const chosen = settings.roleModels?.reviewer;
  if (chosen === undefined && settings.reviewModel !== DEFAULT_MODEL) return settings.reviewModel;
  return registry.modelFor("reviewer");
}

export function createServer(opts: {
  config: BenchConfig;
  registry: SessionRegistryLike;
  /** Injected by the tests, which must not reach GitHub. */
  refs?: RefIndex;
  /** Where the built shell is. Injected by the tests, which run from source
   * and so have no bundle beside index.html. */
  clientDir?: string;
  /** Injected by the tests, which must not reach Anthropic. */
  checkKey?: (key: string) => Promise<KeyCheck>;
  /** The same, for OpenRouter. */
  checkRouterKey?: (key: string) => Promise<KeyCheck>;
  /** The same, for what an OAuth token has spent. */
  keyUsage?: (key: string) => Promise<Usage>;
  /** The same, for the OpenRouter credit meter. */
  credit?: () => Promise<Credit>;
  /** Where the usage panel's numbers come from. Injected by the tests, and
   * by index.ts with the key the registry is holding - the server itself is
   * deliberately unable to read that key. */
  usage?: () => Promise<Usage>;
  /** The Google identity this daemon holds, if remote has ever been turned
   * on. Absent is exactly what a daemon with no `~/.bench/firebase.json`
   * looks like - which is most daemons, and every one of them today. */
  remote?: RemoteControllerLike;
  /** The power targets this daemon controls, from `~/.bench/power.json`.
   * Absent is a daemon with none, which answers `[]` and refuses every
   * action. */
  power?: PowerHub;
  /** Messages to and from specialists on the developer's other machines. */
  peers?: Pick<PeerLink, "roster" | "tell" | "tabs" | "receive">;
  /** The daemon's handle on the compression proxy, for the status line the
   * settings dialog shows. Absent in tests, which report it as not there. */
  headroom?: HeadroomProxy;
  /** Whether this checkout is behind its remote, pushed alongside the
   * roster - see `pinnedKeyNotice` above and `SelfUpdateWatcher` (#146).
   * Absent on a daemon that could not read its own git state at startup, in
   * which case the two routes below answer 404 rather than pretending. */
  selfUpdate?: {
    current(): SelfUpdateStatus;
    tick(): Promise<void>;
    /** Pushed alongside the roster the moment a run starts or settles - see
     * `POST /api/update` below and #150. */
    setRunning(running: boolean): void;
    setRunError(error: string): void;
  };
  /** Injected by the tests, which must not run a real `git`/`pnpm`. */
  runSelfUpdate?: (deps: { root: string; home: string }) => Promise<UpdateResult>;
  /** Injected by the tests, which must not spawn a real detached worker. */
  askForRestart?: (home: string, build: boolean, cliPath: string) => void;
}) {
  const { config, registry } = opts;
  const index = opts.refs ?? new RefIndex();
  const clientDir = opts.clientDir ?? CLIENT_DIR;
  const verify = opts.checkKey ?? checkKey;
  const verifyRouter = opts.checkRouterKey ?? checkRouterKey;
  const usageOf = opts.keyUsage ?? fetchUsage;

  const spent = opts.usage ?? usageSource({ benchKey: () => null });
  const routerSpent = opts.credit ?? creditSource({ key: () => null });
  const remote = opts.remote ?? REMOTE_OFF;
  const headroom = opts.headroom;
  const selfUpdate = opts.selfUpdate;
  const runUpdate = opts.runSelfUpdate ?? runSelfUpdate;
  const restart = opts.askForRestart ?? askForRestart;
  /** Held for the life of one `runUpdate` call - a second tap, a second tab,
   * or a retried request must never run `pnpm install`/`pnpm build` in the
   * same checkout while the first is still writing to it. Cleared in a
   * `finally` so a throw cannot wedge every future tap behind a lock nobody
   * will ever release. */
  let updateInFlight: Promise<UpdateResult> | null = null;

  /**
   * A throw inside an async request handler is not caught by anything: node
   * does not await the promise it returns, so it becomes an unhandled
   * rejection and the process exits. One bad route therefore took down every
   * specialist on the bench - which is what stopping a turn did, by way of a
   * later message reaching a session whose process had gone.
   *
   * A request that fails should fail. The daemon supervising six agents
   * should not.
   */
  /**
   * The editor extensions currently connected, as opposed to cockpits.
   *
   * Both speak `/events`; an editor says so with `?as=editor` on connect.
   * Kept here rather than derived from `wss.clients` because the route that
   * targets them runs inside `handle` below, which is closed over before the
   * socket server exists.
   */
  const editors = new Set<WebSocket>();

  const server = createHttpServer((req, res) => {
    void handle(req, res).catch((error) => {
      process.stderr.write(`bench: ${req.method} ${req.url} failed: ${String(error)}\n`);
      if (!res.headersSent) json(res, 500, { error: "the daemon failed to handle that" });
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;

    // Set before anything answers, so every route carries them - including
    // the ones that refuse. A 401 a browser cannot read is a cockpit that
    // cannot tell a wrong token from an unreachable machine.
    const origin = req.headers.origin;
    for (const [name, value] of Object.entries(corsHeaders(origin))) res.setHeader(name, value);

    // The browser asking whether it may, which it does before any request
    // carrying a token. There is nothing to authorise yet and nothing to say.
    if (isPreflight(req.method, origin)) {
      res.writeHead(204).end();
      return;
    }

    // The shell bootstraps without a token; everything with data behind it
    // requires one, so nothing else on the machine can drive the agents.
    // A session has a URL, so the shell answers there as well as at the root.
    // The client reads the id back out of the path; the daemon does not need
    // to know it, and never turns it into a filesystem path.
    const isShell = path === "/" || /^\/s\/[A-Za-z0-9-]+\/?$/.test(path) || /^\/workstations\/?$/.test(path);
    if (isShell || path in STATIC) {
      const file = isShell ? "index.html" : path.slice(1);
      try {
        const body = await readFile(join(clientDir, file));
        res.writeHead(200, {
          "content-type": isShell ? "text/html; charset=utf-8" : STATIC[path],
          // Revalidate rather than assume. The shell is rebuilt while the
          // daemon runs, and a heuristically cached app.js is a cockpit a
          // build behind the daemon it is talking to.
          "cache-control": "no-cache",
        });
        res.end(body);
      } catch {
        res.writeHead(404).end("not found");
      }
      return;
    }

    const openRouterProxy = path.match(/^\/api\/openrouter(?:\/([^/]+))?\/v1\/messages$/);
    if (openRouterProxy && req.method === "POST") {
      const sessionId = openRouterProxy[1];
      await handleGeminiProxy(req, res, sessionId, registry);
      return;
    }

    const token = req.headers["x-bench-token"] ?? url.searchParams.get("token");
    if (token !== config.token) {
      json(res, 401, { error: "unauthorized" });
      return;
    }

    // Behind the token, and built from it: an installed cockpit launches at
    // its own start_url with nobody to paste a link, so the token has to be
    // in the manifest - which means the manifest cannot be a static file.
    if (path === "/manifest.webmanifest") {
      res.writeHead(200, {
        "content-type": "application/manifest+json; charset=utf-8",
        // Nothing that carries a token gets to sit in a disk cache.
        "cache-control": "no-store",
      });
      res.end(JSON.stringify(benchManifest(config.token)));
      return;
    }

    // The rules travel with what a specialist is actually told, so the page
    // can show that back rather than describing it.
    if (path === "/api/settings" && req.method === "GET") {
      const settings = registry.getSettings();
      json(res, 200, { settings, framing: houseRules(settings) });
      return;
    }

    if (path === "/api/settings" && req.method === "POST") {
      try {
        let body = await readBody(req);
        // The switch is this machine's own (#239): a relayed save keeps it as
        // stored and saves the rest, since a phone posts every field.
        if (req.headers["x-bench-relay"] === "remote") {
          body = { ...(body as object), peerMessages: registry.getSettings().peerMessages };
        }
        const settings = await registry.saveSettings(body);
        json(res, 200, { settings, framing: houseRules(settings) });
      } catch {
        // Either a field over its cap, or a body that is not a whole set of
        // settings - and half a set would erase the half it left out.
        json(res, 400, { error: "settings must arrive whole, and short enough to send every turn" });
      }
      return;
    }

    /**
     * The daemon's Google identity - whether it is on, whose account, which
     * machine. Everything else about remote (#46) is built behind this: it
     * only says who the daemon is, never moves a command or a byte of a
     * thread. See docs/superpowers/specs/2026-08-31-bench-over-firestore-design.md.
     */
    /**
     * Power controls (#215). A request names a target and an action and
     * nothing else: the body is never read, so there is no field a caller
     * could put a command in. Actions answer 202 at once and run on; the
     * cockpit reads progress from the GET, which can take fifteen minutes.
     */
    if (path === "/api/power" && req.method === "GET") {
      json(res, 200, { targets: opts.power?.list() ?? [] });
      return;
    }
    const powerMatch = /^\/api\/power\/([^/]+)\/([^/]+)$/.exec(path);
    if (powerMatch && req.method === "POST") {
      const [, target, action] = powerMatch.map(decodeURIComponent);
      const source = req.headers["x-bench-relay"] === "remote" ? "remote" : "local";
      const outcome = opts.power?.request(target, action, source)
        ?? { status: 404 as const, error: "no such power target" };
      json(res, outcome.status, "error" in outcome ? { error: outcome.error } : { targets: outcome.targets });
      return;
    }

    /**
     * Specialists on the developer's machines messaging each other (#231).
     * `roster` and `tell` are for a specialist here and answer only this
     * machine (loopback-only.ts); `tabs` and `inbox` are what another
     * machine's daemon asks over the relay. Every rule is in `PeerLink`.
     */
    const peerRoute = /^\/api\/peers\/(roster|tell|tabs|inbox)$/.exec(path)?.[1];
    if (peerRoute && req.method === (peerRoute === "roster" || peerRoute === "tabs" ? "GET" : "POST")) {
      if (isLoopbackOnlyPath(path) && !isLoopbackPeer(req.socket.remoteAddress)) {
        json(res, 403, { error: "only a program on this machine may do that" });
        return;
      }
      const { peers } = opts;
      if (!peers) { json(res, 409, { error: "this Bench cannot reach other machines" }); return; }
      try {
        if (peerRoute === "roster") json(res, 200, { machines: await peers.roster(url.searchParams.get("from") ?? "") });
        else if (peerRoute === "tabs") json(res, 200, { tabs: await peers.tabs(url.searchParams.get("project") ?? "") });
        else if (peerRoute === "tell") json(res, 200, await peers.tell(await readBody(req)));
        else json(res, 200, await peers.receive(await readBody(req)));
      } catch (error) {
        if (error instanceof PeerRefused) { json(res, error.status, { error: error.message }); return; }
        process.stderr.write(`bench: ${path} failed: ${String(error)}\n`);
        json(res, 502, { error: "could not reach your other machines; Bench's connection to the cloud may be down" });
      }
      return;
    }

    if (path === "/api/remote" && req.method === "GET") {
      json(res, 200, remote.state());
      return;
    }

    /**
     * Turning remote on. The cockpit has already signed in with Google in
     * this browser and hands over what `signInWithPopup` gave it - the
     * daemon exchanges the refresh token for its own ID token from here on,
     * so the browser tab does not need to stay open for the daemon to stay
     * signed in.
     */
    if (path === "/api/remote/identity" && req.method === "POST") {
      const body = await readBody(req);
      const refreshToken = String(body?.refreshToken ?? "").trim();
      const uid = String(body?.uid ?? "").trim();
      const email = typeof body?.email === "string" ? body.email.trim() : undefined;
      if (refreshToken === "" || uid === "") {
        json(res, 400, { error: "refreshToken and uid are both required" });
        return;
      }
      try {
        json(res, 200, await remote.connect(refreshToken, uid, email));
      } catch (error) {
        json(res, 400, { error: String(error instanceof Error ? error.message : error) });
      }
      return;
    }

    if (path === "/api/remote" && req.method === "DELETE") {
      json(res, 200, await remote.disconnect());
      return;
    }

    /** "Which laptop is this" is a question the cockpit has to answer in a
     * word, and the word is whatever the developer typed here. */
    if (path === "/api/remote/machine" && req.method === "POST") {
      const name = String((await readBody(req))?.name ?? "").trim();
      if (name === "") {
        json(res, 400, { error: "a machine needs a name" });
        return;
      }
      try {
        json(res, 200, await remote.renameMachine(name));
      } catch (error) {
        json(res, 400, { error: String(error instanceof Error ? error.message : error) });
      }
      return;
    }

    /**
     * The developer's Anthropic keys, synced down from their profile. Held
     * by the daemon for as long as it runs and never written down: the
     * states go out, the keys themselves never do.
     */
    if (path === "/api/anthropic-keys" && req.method === "GET") {
      // The profile polls this every minute: it is where a window filling up
      // mid-afternoon gets noticed, and where the next usable key takes over.
      await registry.refreshManagedUsage(usageOf);
      json(res, 200, { credentials: registry.managedApiKeyStates() });
      return;
    }

    if (path === "/api/anthropic-keys" && req.method === "POST") {
      const input = (await readBody(req))?.credentials;
      if (!Array.isArray(input) || input.length > 100) {
        json(res, 400, { error: "credentials must be a list" });
        return;
      }
      registry.setManagedApiKeys(await checkManaged(input, { check: verify, usageOf, fallbackLabel: "Anthropic key" }));
      json(res, 200, { credentials: registry.managedApiKeyStates() });
      return;
    }

    /**
     * Lending the active key to another program on this machine (#174), so it
     * bills the profile's keys and rotates with them instead of running on
     * the machine's own login.
     *
     * The token is not enough here. The cockpit can be opened from a phone,
     * and these two answer with a key, so the socket's own peer has to be this
     * machine as well. Never a header: anything in a header the client wrote.
     */
    if (isLoopbackOnlyPath(path) && !isLoopbackPeer(req.socket.remoteAddress)) {
      json(res, 403, { error: "only a program on this machine may do that" });
      return;
    }

    if (path === "/api/anthropic-keys/active" && req.method === "GET") {
      json(res, 200, registry.lendActiveManagedKey(), { "cache-control": "no-store" });
      return;
    }

    if (path === "/api/anthropic-keys/exhausted" && req.method === "POST") {
      const input = await readBody(req);
      const body = (input && typeof input === "object" ? input : {}) as { id?: unknown; said?: unknown };
      const { id, said } = body;
      if (typeof id !== "string" || (said !== undefined && typeof said !== "string")) {
        json(res, 400, { error: "id must be a string, and said a string if given" });
        return;
      }
      json(res, 200, registry.reportManagedKeyExhausted(id, said), { "cache-control": "no-store" });
      return;
    }

    /**
     * Which Anthropic credential to spend, set from the Profile dialog.
     * `id: null` clears the pin and returns to the ordinary rule.
     */
    if (path === "/api/anthropic-keys/pin" && req.method === "POST") {
      const input = await readBody(req);
      const id = input && typeof input === "object" ? (input as { id?: unknown }).id : undefined;
      if (id !== null && typeof id !== "string") {
        json(res, 400, { error: "id must be a string or null" });
        return;
      }
      await registry.setPinnedManagedKey(id);
      json(res, 200, { credentials: registry.managedApiKeyStates() });
      return;
    }

    /**
     * What the credential behind this bench has spent.
     *
     * Nothing here is secret in the way the key is - it is percentages of
     * the developer's own windows - but it is theirs, so it goes out behind
     * the same token as everything else.
     */
    if (path === "/api/usage" && req.method === "GET") {
      json(res, 200, await spent());
      return;
    }

    /**
     * Whether the compression proxy is there and up. The settings dialog
     * reads this to say plainly which of the three cases the toggle is in:
     * nothing installed, running, or installed but refusing to start - the
     * difference between "install it" and "here is why it will not run".
     */
    if (path === "/api/headroom" && req.method === "GET") {
      json(res, 200, headroom
        ? {
          installed: headroom.installed,
          state: headroom.state,
          url: headroom.url(),
          port: config.headroomPort,
          reason: headroom.reason,
        }
        : { installed: false, state: "absent", url: null, port: config.headroomPort, reason: null });
      return;
    }

    /**
     * The developer's OpenRouter keys, synced down from their profile.
     *
     * Same life as the Anthropic keys above - held while the daemon runs,
     * never written down - and the same two routes, so the cockpit treats
     * both the same way.
     */
    if (path === "/api/openrouter/keys" && req.method === "GET") {
      json(res, 200, { credentials: registry.managedRouterKeyStates() });
      return;
    }

    if (path === "/api/openrouter/keys" && req.method === "POST") {
      const input = (await readBody(req))?.credentials;
      if (!Array.isArray(input) || input.length > 100) {
        json(res, 400, { error: "credentials must be a list" });
        return;
      }
      registry.setManagedRouterKeys(await checkManaged(input, { check: verifyRouter, usageOf, fallbackLabel: "OpenRouter key" }));
      json(res, 200, { credentials: registry.managedRouterKeyStates() });
      return;
    }

    /**
     * Every model OpenRouter serves.
     *
     * Read from OpenRouter rather than kept in a list here: a hand-maintained
     * list is one that goes stale invisibly, which is exactly what happened
     * to the one this replaced. Behind the token like everything else - it is
     * public information, but the cockpit asking for it is not a reason to
     * open a route that needs nothing.
     */
    /**
     * What the OpenRouter key has spent, for the meter beside the model name.
     *
     * A specialist on an OpenRouter model never touches the Anthropic
     * subscription, so the panel that reports that subscription is answering
     * about an account this turn will not be billed to. This is the account
     * it will.
     */
    if (path === "/api/openrouter/usage" && req.method === "GET") {
      json(res, 200, await routerSpent());
      return;
    }

    /**
     * The turn every model is priced against.
     *
     * Its own route rather than a field on the model list, because the two
     * change on completely different clocks: the catalogue is fetched once
     * and kept for the life of the daemon, and this moves every time any
     * specialist finishes a turn.
     */
    if (path === "/api/turn-shape" && req.method === "GET") {
      json(res, 200, await registry.typicalTurn());
      return;
    }

    /**
     * What this bench has spent, for good.
     *
     * Not derived from the roster, which is exactly the point: a roster only
     * knows about specialists that still exist, and closing one is the
     * ordinary end of a piece of work. Every total drawn from rows was a
     * total of the survivors.
     *
     * The two kinds of money stay apart, and the part of the figure that is
     * an estimate rather than a settled charge is reported alongside it -
     * a proxied turn priced from the catalogue measured 1.46x under against
     * the same requests billed by OpenRouter, so a total that hid which was
     * which would be a total nobody could act on.
     */
    if (path === "/api/spend" && req.method === "GET") {
      const project = url.searchParams.get("project");
      json(res, 200, await registry.spend(project));
      return;
    }

    if (path === "/api/openrouter/models" && req.method === "GET") {
      try {
        json(res, 200, { models: await registry.catalogue() });
      } catch (error) {
        // The picker still opens on Anthropic's four. Saying why beats an
        // empty list that looks like OpenRouter has nothing.
        json(res, 502, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (path === "/api/antigravity/models" && req.method === "GET") {
      json(res, 200, { models: await antigravityModels(config.agyBin) }, { "cache-control": "no-store, no-cache, must-revalidate" });
      return;
    }

    // Where else this same daemon answers. Without the token: the client
    // asking already holds one, and a list of addresses is not a secret while
    // the key that opens them is.
    if (path === "/api/addresses" && req.method === "GET") {
      json(res, 200, {
        origins: cockpitOrigins({ host: config.host, port: config.port }),
        loopbackOnly: isLoopback(config.host),
      });
      return;
    }

    if (path === "/api/projects" && req.method === "GET") {
      json(res, 200, { projects: await listProjects(config.projectsRoot) });
      return;
    }

    if (path === "/api/sessions" && req.method === "POST") {
      const body = await readBody(req);
      if (!body.project || !body.label) {
        json(res, 400, { error: "project and label are required" });
        return;
      }
      // Said here rather than left to fail at the worktree, where it surfaces
      // as a provisioning error with a git message under it.
      if (!labelIsUsable(String(body.label))) {
        json(res, 400, { error: "that label is empty or too long to name anything" });
        return;
      }
      try {
        const id = await registry.create({
          project: String(body.project),
          label: String(body.label),
          // Empty rather than Opus when the caller says nothing: the registry
          // fills it from the role, which is what knows whether this is a
          // researcher that should cost a fifth of a cent.
          model: body.model === undefined ? "" : String(body.model),
          role: typeof body.role === "string" ? body.role : undefined,
          // Absent means isolated. A caller that has not heard of the toggle
          // gets the safer of the two.
          isolated: body.isolated !== false,
          // Present only when another specialist's `bench new` made the
          // request - the CLI sends its own session id, the cockpit sends
          // nothing. What that decides is in registry.send().
          ...(typeof body.createdBy === "string" ? { createdBy: body.createdBy } : {}),
          // Present only when a remote cockpit made the request - see #76.
          // Absent (the local cockpit, the CLI) leaves the existing rule
          // (inherit from createdBy, else false) untouched.
          ...(typeof body.broadcast === "boolean" ? { broadcast: body.broadcast } : {}),
        });
        // The role may have resolved the empty string the caller sent into
        // whatever that role runs on - `bench new`'s own confirmation is the
        // only moment a specialist learns what it just staffed something on.
        json(res, 200, { id, model: registry.get(id)?.model ?? "" });
      } catch (error) {
        // Caught here rather than left to the wrapper, which answers 500 with
        // a sentence that says nothing. The reasons a creation is refused are
        // things the developer can act on - no key for that provider, no way
        // to run the proxy, a proxy that would not start - and the dialog
        // they are still looking at is where those belong.
        process.stderr.write(`bench: could not create a specialist: ${String(error)}\n`);
        json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (path === "/api/roster" && req.method === "GET") {
      json(res, 200, { rows: registry.list() });
      return;
    }

    /**
     * The first tap of the update button (#146). Machine-global, so the
     * client must send it with `local: true` - see `api.ts` and #139, the
     * bug this exists not to repeat. Refuses outright on a dirty tree or a
     * merge that would not fast-forward; never stashes, never touches
     * uncommitted work.
     *
     * Answers as soon as the run has *started*, not when it finishes (#150):
     * a pull-install-build can run for minutes, well past any client's own
     * timeout, and a client timeout is not a failed update. The pushed
     * status is what the button watches from here - `setRunning` marks it
     * before this answers at all, so a push racing this response already
     * agrees with it, and the `.then`/`.catch` below land the outcome once
     * the run settles: `selfUpdate.tick()` on success, so the cockpit does
     * not wait out its five-minute interval to notice the new head, or
     * `setRunError` with the refusal on failure. Detached from `handle`'s
     * own promise on purpose - a throw in here must not become the
     * unhandled rejection the comment above `editors` warns about, so every
     * branch below is caught.
     */
    if (path === "/api/update" && req.method === "POST") {
      if (!selfUpdate) { json(res, 404, { error: "this daemon could not read its own git state" }); return; }
      if (updateInFlight) { json(res, 409, { error: "an update is already running on this daemon" }); return; }
      const su = selfUpdate;
      const run = runUpdate({ root: config.installRoot, home: config.home });
      updateInFlight = run;
      su.setRunning(true);
      run
        .then(async (result) => {
          if (result.ok) await su.tick();
          else su.setRunError(result.error ?? "update failed");
        })
        .catch((error) => {
          su.setRunError(error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          updateInFlight = null;
          su.setRunning(false);
        });
      json(res, 202, { ok: true });
      return;
    }

    /**
     * The second tap. `build: false` - the first tap already built; see
     * `askForRestart`'s own header comment for what "asking to be killed"
     * means from in here. Answers before any of that happens: the wait
     * belongs to the cockpit, which shows it, not to this response.
     */
    if (path === "/api/update/restart" && req.method === "POST") {
      if (!selfUpdate) { json(res, 404, { error: "this daemon could not read its own git state" }); return; }
      restart(config.home, false, join(config.installRoot, "dist", "cli", "bench.js"));
      json(res, 200, { ok: true });
      return;
    }

    const reportApi = path.match(/^\/api\/sessions\/([^/]+)\/report\/(\d+)$/);
    if (reportApi && req.method === "GET") {
      const session = registry.get(reportApi[1]);
      if (!session) { json(res, 404, { error: "no such session" }); return; }

      const report = await findReport(session.reportsDir, Number(reportApi[2]));
      if (!report) { json(res, 404, { error: "no such report" }); return; }

      json(res, 200, { seq: report.seq, decision: report.decision, malformed: report.malformed });
      return;
    }

    // An image the developer attached, read back out of the session's own
    // directory so the thread can show what was sent. The name is matched
    // against the shape bench writes rather than sanitised - see
    // attachmentPath - so this route cannot be walked out of that directory.
    const image = path.match(/^\/api\/sessions\/([^/]+)\/image\/([^/]+)$/);
    if (image && req.method === "GET") {
      const session = registry.get(image[1]);
      if (!session) { json(res, 404, { error: "no such session" }); return; }

      const file = attachmentPath(session.reportsDir, image[2]);
      if (!file) { json(res, 404, { error: "no such image" }); return; }

      let bytes: Buffer;
      try {
        bytes = await readFile(file);
      } catch {
        json(res, 404, { error: "no such image" });
        return;
      }

      // CORS is already on the response - every route gets it above.
      res.writeHead(200, {
        "content-type": mediaTypeForName(image[2]),
        // The name holds a UUID, so the bytes under it never change.
        "cache-control": "private, max-age=31536000, immutable",
      });
      res.end(bytes);
      return;
    }

    // The end-of-turn check (hooks/bench-hook.ts "report-check"): what this
    // turn changed and where its report would be. Loopback only.
    const turnCheck = path.match(/^\/api\/sessions\/([^/]+)\/turn-check$/);
    if (turnCheck && req.method === "GET") {
      const state = (await registry.turnCheck?.(turnCheck[1])) ?? null;
      if (!state) { json(res, 404, { error: "no live turn" }); return; }
      json(res, 200, state);
      return;
    }

    // `bench publish <file>`: upload it to the developer's Storage and hand
    // back a link anyone holding it can open (publish.ts). Loopback only -
    // see loopback-only.ts - and only with remote on, which is what signs in.
    if (path === "/api/publish" && req.method === "POST") {
      const body = await readBody(req);
      const target = typeof body?.path === "string" ? body.path : "";
      if (target === "") { json(res, 400, { error: "path is required" }); return; }
      const auth = remote.storageAuth?.() ?? null;
      if (!auth) { json(res, 409, { error: "remote is off on this machine - turn it on in Settings so Bench can sign in to Storage" }); return; }
      try {
        const reportDirs = registry.list().map((r) => registry.get(r.id)?.reportsDir).filter((d): d is string => !!d);
        const file = await readForPublish(target, reportDirs);
        const { url } = await publishBytes(file, auth);
        json(res, 200, { url, name: file.name, bytes: file.bytes.length });
      } catch (error) {
        json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    const reportHtml = path.match(/^\/r\/([^/]+)\/([^/]+)\/(report|reply)\.html$/);
    if (reportHtml && req.method === "GET") {
      const seq = Number(reportHtml[2]);
      const artifact = reportHtml[3];
      // The sequence is the only client-supplied part of the path, so it
      // must be a plain positive integer or the request is refused.
      if (!Number.isInteger(seq) || seq < 1) { res.writeHead(400).end("bad sequence"); return; }

      const session = registry.get(reportHtml[1]);
      if (!session) { res.writeHead(404).end("no such session"); return; }

      // A reply artifact stands alone - it has no decision.json, so it is
      // read by path rather than through findReport.
      const htmlPath = artifact === "reply"
        ? join(session.reportsDir, String(seq), "reply.html")
        : (await findReport(session.reportsDir, seq))?.htmlPath ?? null;
      if (!htmlPath) { res.writeHead(404).end("no such report"); return; }

      let body: string;
      try {
        body = await readFile(htmlPath, "utf8");
      } catch {
        res.writeHead(404).end("no such artifact");
        return;
      }
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": REPORT_CSP,
      });
      // The skills ask for a fragment; the frame supplies the page it sits in,
      // drawn in whichever theme the cockpit that asked for it is on.
      res.end(artifactPage(body, url.searchParams.get("theme") ?? undefined));
      return;
    }

    const thread = path.match(/^\/api\/sessions\/([^/]+)\/thread$/);
    if (thread && req.method === "GET") {
      const session = registry.get(thread[1]);
      if (!session) { json(res, 404, { error: "no such session" }); return; }
      json(res, 200, { entries: await readThread(session.threadPath) });
      return;
    }

    // What the numbers in a thread are about. Answered per session because
    // #12 belongs to the repository the specialist is working in.
    const refs = path.match(/^\/api\/sessions\/([^/]+)\/refs$/);
    if (refs && req.method === "GET") {
      const project = registry.list().find((r) => r.id === refs[1])?.project;
      if (!project) { json(res, 404, { error: "no such session" }); return; }

      const numbers = (url.searchParams.get("n") ?? "")
        .split(",")
        .map((n) => Number(n.trim()))
        .filter((n) => Number.isInteger(n) && n > 0)
        .slice(0, 40);

      json(res, 200, { refs: numbers.length === 0 ? [] : await index.lookup(project, numbers) });
      return;
    }

    // What has been happening on the project's repository. Per session, like
    // the references, because it is that specialist's project being asked
    // about - and because the daemon never takes a path from a URL.
    const github = path.match(/^\/api\/sessions\/([^/]+)\/github$/);
    if (github && req.method === "GET") {
      const project = registry.list().find((r) => r.id === github[1])?.project;
      if (!project) { json(res, 404, { error: "no such session" }); return; }
      json(res, 200, await index.recent(project));
      return;
    }

    const message = path.match(/^\/api\/sessions\/([^/]+)\/message$/);
    if (message && req.method === "POST") {
      const session = registry.get(message[1]);
      if (!session) { json(res, 404, { error: "no such session" }); return; }

      const body = await readBody(req);
      const text = String(body.text ?? "").trim();

      const attached = await acceptAttachments(body, session);
      if ("error" in attached) { json(res, 400, { error: attached.error }); return; }
      const files = await acceptFiles(body, session, remote.storageAuth?.() ?? null);
      if ("error" in files) { json(res, 400, { error: files.error }); return; }
      attached.images.push(...files.images);

      // A screenshot on its own is a whole message - "look at this" is what
      // the picture is for. Only an empty message with nothing attached is
      // the mistake this ever meant to catch.
      if (text === "" && attached.images.length === 0 && files.refs.length === 0) {
        json(res, 400, { error: "text is required" });
        return;
      }

      // A dead process cannot be queued into, and silently accepting the
      // message would strand it forever. A specialist restored from disk has
      // no process yet either, but prompting it is what brings it back.
      if (!session.alive && !session.revivable) {
        json(res, 409, { error: "session is not running" });
        return;
      }

      // Who is talking. `bench tell` sends its own session id; the cockpit's
      // composer sends nothing, and that difference is the whole of what
      // decides whether the message is held for the developer to read - see
      // registry.send(). Without it, the developer's own first message to a
      // spawned tab came back at them as something to dispatch.
      const from = typeof body.from === "string" && body.from !== "" ? body.from : undefined;
      const messageId = typeof body.messageId === "string" && body.messageId !== "" ? body.messageId : undefined;

      const duplicate = registry.send(message[1], text, from, attached.images, messageId, undefined, files);
      if (!duplicate && from !== undefined) registry.recordSent?.(from, message[1], text);

      // #160: 126 of 289 deliveries in one transcript were duplicates, in
      // bursts as tight as 86ms median - a retry loop somewhere on the way
      // in, not a person pressing send twice. No log survived to say which
      // caller it was, so this line is the evidence the next burst leaves
      // behind: who called it, what they sent, and whether this daemon
      // recognised it as a repeat.
      process.stderr.write(
        `bench: message ${message[1]} from=${from ?? "cockpit"} `
        + `ip=${req.socket.remoteAddress ?? "?"} id=${messageId ?? "-"} `
        + `hash=${createHash("sha256").update(text).digest("hex").slice(0, 12)}`
        + `${duplicate ? " duplicate" : ""}\n`,
      );

      // Whether it is sitting held for the developer rather than running -
      // `bench tell` says so, or the agent reads "told" as "started".
      const held = from !== undefined && registry.list().find((r) => r.id === message[1])?.status === "awaiting_dispatch";
      json(res, 200, duplicate ? { ok: true, duplicate: true } : held ? { ok: true, held: true } : { ok: true });
      return;
    }

    // A second pair of eyes on one specialist's work, opened from its report.
    // A whole session rather than a subagent: its own worktree, its own
    // conversation, and a report of its own to answer - a reviewer that
    // reports upward into the thing it is reviewing is not independent of it.
    const review = path.match(/^\/api\/sessions\/([^/]+)\/review$/);
    if (review && req.method === "POST") {
      const subject = registry.list().find((r) => r.id === review[1]);
      if (!subject) { json(res, 404, { error: "no such session" }); return; }
      if (subject.branch === "") {
        json(res, 409, { error: "it has no branch to review yet" });
        return;
      }

      const body = await readBody(req);
      const seq = Number(body.seq);
      const reportPath = Number.isInteger(seq) && seq > 0
        ? join(subject.project, ".bench", "reports", subject.id, String(seq), "report.html")
        : null;

      const id = await registry.create({
        project: subject.project,
        label: reviewLabel(subject.label),
        // The developer's standing answer to "who reviews", since nothing
        // asks them at the moment a reviewer is opened. An explicitly chosen
        // review model still wins; otherwise this is the reviewer role, and
        // the registry answers for it.
        model: body.model === undefined ? reviewerModel(registry) : String(body.model),
        role: "reviewer",
        isolated: true,
      });
      registry.send(id, reviewBrief({
        label: subject.label,
        branch: subject.branch,
        reportPath,
      }), undefined, [], undefined, { kind: "bench" });

      json(res, 200, { id });
      return;
    }

    // What a specialist is called, changed from the header. The branch is
    // not renamed with it: see the note in the registry.
    const rename = path.match(/^\/api\/sessions\/([^/]+)\/label$/);
    if (rename && req.method === "POST") {
      const body = await readBody(req);
      const label = typeof body.label === "string" ? body.label : "";
      if (!labelIsUsable(label)) {
        json(res, 400, { error: "that label is empty or too long to name anything" });
        return;
      }
      if (!registry.rename(rename[1], label)) {
        json(res, 404, { error: "no such session" });
        return;
      }
      json(res, 200, { label: label.trim() });
      return;
    }

    /**
     * What this specialist runs on, changed after it was made.
     *
     * Refused here rather than on the next prompt when the new model needs a
     * provider the bench has no key for: the modal the developer is looking
     * at is where that belongs, and a prompt that dies two minutes later is
     * the failure this whole path exists to avoid.
     */
    const remodel = path.match(/^\/api\/sessions\/([^/]+)\/model$/);
    if (remodel && req.method === "POST") {
      if (!registry.get(remodel[1])) { json(res, 404, { error: "no such session" }); return; }
      const model = String((await readBody(req))?.model ?? "");
      try {
        await registry.setModel(remodel[1], model);
        json(res, 200, { model });
      } catch (error) {
        process.stderr.write(`bench: could not change the model: ${String(error)}\n`);
        json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    const reasoningEffortRoute = path.match(/^\/api\/sessions\/([^/]+)\/reasoning-effort$/);
    if (reasoningEffortRoute && req.method === "POST") {
      if (!registry.get(reasoningEffortRoute[1])) { json(res, 404, { error: "no such session" }); return; }
      const reasoningEffort = String((await readBody(req))?.reasoningEffort ?? "");
      if (!["none", "low", "medium", "high"].includes(reasoningEffort)) {
        json(res, 400, { error: "invalid reasoning effort level" });
        return;
      }
      try {
        await registry.setReasoningEffort(reasoningEffortRoute[1], reasoningEffort as any);
        json(res, 200, { reasoningEffort });
      } catch (error) {
        process.stderr.write(`bench: could not change reasoning effort: ${String(error)}\n`);
        json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    /**
     * Releasing a tab another specialist spun up: the message it was told,
     * finally reaching the process.
     */
    const dispatch = path.match(/^\/api\/sessions\/([^/]+)\/dispatch$/);
    if (dispatch && req.method === "POST") {
      if (!registry.get(dispatch[1])) { json(res, 404, { error: "no such session" }); return; }
      try {
        await registry.dispatch(dispatch[1]);
        json(res, 200, { ok: true });
      } catch (error) {
        json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    /** Discarding a held message. The tab stays, empty, as if it were never told. */
    const decline = path.match(/^\/api\/sessions\/([^/]+)\/decline$/);
    if (decline && req.method === "POST") {
      if (!registry.get(decline[1])) { json(res, 404, { error: "no such session" }); return; }
      registry.decline(decline[1]);
      json(res, 200, { ok: true });
      return;
    }

    /**
     * What kind of agent this is.
     *
     * Same shape as the model route above, because it is the same kind of
     * change: recorded now, in force on the next prompt, because the role
     * reaches the process as a system prompt and that is fixed at spawn.
     */
    const reroute = path.match(/^\/api\/sessions\/([^/]+)\/role$/);
    if (reroute && req.method === "POST") {
      if (!registry.get(reroute[1])) { json(res, 404, { error: "no such session" }); return; }
      const asked = (await readBody(req))?.role;
      if (!isRole(asked)) { json(res, 400, { error: "not a role this bench has" }); return; }
      try {
        await registry.setRole(reroute[1], asked);
        // The model may have moved with the role, so it is said back.
        json(res, 200, { role: asked, model: registry.list().find((r) => r.id === reroute[1])?.model });
      } catch (error) {
        process.stderr.write(`bench: could not change the role: ${String(error)}\n`);
        json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    /**
     * Whether this specialist - and its sub-agent tabs - may be mirrored to
     * Firestore. See "Build broadcast first" in the design; every other
     * remote route in this file refuses a session this is false for.
     */
    const broadcast = path.match(/^\/api\/sessions\/([^/]+)\/broadcast$/);
    if (broadcast && req.method === "POST") {
      if (!registry.get(broadcast[1])) { json(res, 404, { error: "no such session" }); return; }
      const on = (await readBody(req))?.broadcast;
      if (typeof on !== "boolean") { json(res, 400, { error: "broadcast must be true or false" }); return; }
      await registry.setBroadcast(broadcast[1], on);
      json(res, 200, { broadcast: on });
      return;
    }

    const answer = path.match(/^\/api\/sessions\/([^/]+)\/answer$/);
    if (answer && req.method === "POST") {
      const answering = registry.get(answer[1]);
      if (!answering) { json(res, 404, { error: "no such session" }); return; }
      const body = await readBody(req);

      // A decision often turns on a picture - "which of these two is right" -
      // so replying to one takes images on the same terms as a plain message.
      const attached = await acceptAttachments(body, answering);
      if ("error" in attached) { json(res, 400, { error: attached.error }); return; }
      const files = await acceptFiles(body, answering, remote.storageAuth?.() ?? null);
      if ("error" in files) { json(res, 400, { error: files.error }); return; }
      attached.images.push(...files.images);

      // An intake answers many questions at once; the single-option shape is
      // still what a plain spec_approval or completion sends back.
      if (body.answers !== undefined) {
        const answers = readIntakeAnswers(body.answers);
        if (!answers) { json(res, 400, { error: "answers is malformed" }); return; }
        registry.send(answer[1], formatIntake(answers, body.text), undefined, attached.images, undefined, undefined, files);
      } else {
        registry.send(
          answer[1], formatAnswer(body.optionId, body.text), undefined, attached.images, undefined, undefined, files,
        );
      }
      json(res, 200, { ok: true });
      return;
    }

    const plan = path.match(/^\/api\/sessions\/([^/]+)\/plan$/);
    if (plan && req.method === "GET") {
      const session = registry.get(plan[1]);
      if (!session) { json(res, 404, { error: "no such session" }); return; }
      json(res, 200, { steps: await readPlan(session.reportsDir) });
      return;
    }

    /**
     * Point whatever editors are listening at a project (#129).
     *
     * Answers with how many were actually told. The cockpit needs that: the
     * developer opens VS Code themselves, so "no editor is listening" is a
     * normal state rather than an error, and a button that drew a tick
     * either way would be lying about the one case that matters.
     */
    if (path === "/api/editor/target" && req.method === "POST") {
      const body = await readBody(req);
      const project = typeof body.project === "string" ? body.project.trim() : "";
      if (project === "") { json(res, 400, { error: "project is required" }); return; }

      const frame = JSON.stringify({ type: "target", project });
      let delivered = 0;
      for (const socket of editors) {
        if (socket.readyState !== socket.OPEN) continue;
        socket.send(frame);
        delivered++;
      }
      json(res, 200, { delivered });
      return;
    }

    // What a specialist has changed, for the editor's sidebar (#128). Two
    // routes rather than one: the list is asked for often and is small, the
    // blobs are asked for only when a diff is opened.
    const changes = path.match(/^\/api\/sessions\/([^/]+)\/changes$/);
    if (changes && req.method === "GET") {
      const state = await registry.changes(changes[1]);
      if (state === null) { json(res, 404, { error: "no such session" }); return; }
      json(res, 200, state);
      return;
    }

    const blob = path.match(/^\/api\/sessions\/([^/]+)\/blob$/);
    if (blob && req.method === "GET") {
      const wanted = url.searchParams.get("path");
      if (wanted === null) { json(res, 400, { error: "path is required" }); return; }

      const content = await registry.baseBlob(blob[1], wanted);
      // Null covers both "no such session" and "that is not a file we will
      // read" - the second deliberately says no more than the first.
      if (content === null) { json(res, 404, { error: "not available" }); return; }
      json(res, 200, { content });
      return;
    }

    const share = path.match(/^\/api\/sessions\/([^/]+)\/share$/);
    if (share && req.method === "POST") {
      const source = registry.get(share[1]);
      if (!source) { json(res, 404, { error: "no such session" }); return; }

      const body = await readBody(req);
      const seq = Number(body.seq);
      const to: string[] = Array.isArray(body.to) ? body.to.map(String) : [];
      const file = body.file === "reply.html" ? "reply.html" : "report.html";

      if (!Number.isInteger(seq) || seq < 1) { json(res, 400, { error: "seq is required" }); return; }
      if (to.length === 0) { json(res, 400, { error: "nobody to share with" }); return; }

      const row = registry.list().find((r) => r.id === share[1]);
      const report = await findReport(source.reportsDir, seq);
      const message = shareMessage({
        from: row?.label ?? "a specialist",
        title: report?.decision.title ?? `Report ${seq}`,
        path: join(source.reportsDir, String(seq), file),
        note: typeof body.note === "string" ? body.note : undefined,
      });

      // Within the project and nowhere else. A report is about one codebase,
      // and a specialist in another has no worktree it applies to. Enforced
      // here rather than only in the menu: a filter the client draws is not a
      // rule, it is a suggestion.
      const rows = registry.list();
      const sameProject = new Set(
        rows.filter((r) => r.project === row?.project).map((r) => r.id),
      );

      // A specialist that has gone is not a reason to fail the others.
      const sent = to.filter((id) =>
        id !== share[1] && sameProject.has(id) && registry.get(id) !== null);
      for (const id of sent) registry.send(id, message);

      json(res, 200, { sent: sent.length });
      return;
    }

    const close = path.match(/^\/api\/sessions\/([^/]+)\/close$/);
    if (close && req.method === "POST") {
      if (!registry.get(close[1])) { json(res, 404, { error: "no such session" }); return; }
      const body = await readBody(req);
      const result = await registry.close(close[1], { force: body.force === true });

      // Refusing is the point: say what would have been destroyed so the
      // developer can look before deciding to force it.
      if (!result.closed) {
        json(res, 409, {
          error: "the worktree has work that exists nowhere else",
          changes: result.changes,
          unmergedCommits: result.unmergedCommits,
        });
        return;
      }
      json(res, 200, { ok: true });
      return;
    }

    const stop = path.match(/^\/api\/sessions\/([^/]+)\/stop$/);
    if (stop && req.method === "POST") {
      if (!registry.get(stop[1])) { json(res, 404, { error: "no such session" }); return; }
      registry.stop(stop[1]);
      json(res, 200, { ok: true });
      return;
    }

    const clear = path.match(/^\/api\/sessions\/([^/]+)\/clear$/);
    if (clear && req.method === "POST") {
      if (!registry.get(clear[1])) { json(res, 404, { error: "no such session" }); return; }
      registry.clearContext(clear[1]);
      json(res, 200, { ok: true });
      return;
    }

    json(res, 404, { error: "not found" });
  }

  const wss = new WebSocketServer({ server, path: "/events" });

  /**
   * The cockpit holds its roster socket open for as long as the tab is, and
   * `server.close()` waits for every connection to end before it calls back.
   * So Ctrl-C did nothing visible: the daemon stayed up holding the port,
   * the developer killed it, and the next one started beside a specialist
   * that was still running. Twice that ended with two daemons writing one
   * index.
   *
   * Stopping is not a negotiation. The sockets are told, then dropped.
   */
  (server as BenchServer).closeSockets = () => {
    for (const socket of wss.clients) {
      // A code the page reads as "gone, try again" rather than "refused",
      // so an open cockpit reconnects when the daemon comes back.
      socket.close(1001, "bench is stopping");
      socket.terminate();
    }
    wss.close();
    // Keep-alive connections with nothing in flight are the same problem
    // with a shorter fuse.
    server.closeAllConnections();
  };
  wss.on("connection", (socket, req) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.searchParams.get("token") !== config.token) { socket.close(1008, "unauthorized"); return; }

    // An editor gets everything a cockpit does - it wants the roster for its
    // sidebar - and is additionally reachable by the targeting route above.
    if (url.searchParams.get("as") === "editor") editors.add(socket);

    const send = () => socket.send(JSON.stringify({
      type: "roster", rows: registry.list(), pinnedKeyNotice: registry.pinnedKeyNotice(),
      selfUpdate: selfUpdate?.current() ?? null,
    }));
    send();
    registry.on("roster", send);

    // Fire-and-forget, unlike the roster: there is no snapshot to send on
    // connect, because an edit that has already happened is a file already
    // written. Consumers that do not know the type ignore it - the cockpit
    // matches on "roster" and drops everything else.
    const sendEdit = (edit: EditEvent) => socket.send(JSON.stringify({ type: "edit", ...edit }));
    registry.on("edit", sendEdit);

    socket.on("close", () => {
      editors.delete(socket);
      const bus = registry as unknown as { off(e: string, l: (...args: any[]) => void): void };
      bus.off?.("roster", send);
      bus.off?.("edit", sendEdit);
    });
  });

  return server as BenchServer;
}
