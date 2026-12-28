import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";
import { HomeInUse, takeHomeLock } from "./lock.js";
import { clearLaunch, launchEnv, writeLaunch } from "./launch.js";
import { SessionRegistry, type Attention } from "./registry.js";
import { usageSource } from "./usage.js";
import { creditSource } from "./gemini.js";
import { CorruptIndex } from "./store.js";
import { onStopKey } from "./stop-key.js";
import { announceCockpitUrls } from "./urls.js";
import { RemoteController } from "./remote/controller.js";
import type { LocalCaller } from "./remote/command-runner.js";
import { FIREBASE_WEB_CONFIG } from "../shared/firebase-config.js";
import { checkKey } from "./anthropic-key.js";
import { fetchUsage } from "./usage.js";
import { KeySync } from "./key-sync.js";
import { widenConnectAttempts } from "./network.js";
import { findHeadroom, HeadroomProxy } from "./headroom.js";
import { execGit, SelfUpdateWatcher } from "./self-update-watcher.js";
import { antigravityModels } from "./antigravity-models.js";
import { PowerHub, loadPowerConfig } from "./power.js";
import { PeerLink } from "./remote/peers.js";
import { readProjectKey } from "./remote/project-key.js";
import type { FirestoreClient } from "./remote/firestore-rest.js";

// Before anything reaches out: every key check, usage read and Firestore
// call below goes through the same connect path - see network.ts.
widenConnectAttempts();

const config = loadConfig();

// Bench's own version, for the machine document - best effort, since a
// daemon run from somewhere unusual (no package.json beside it) should still
// start rather than fail here.
const version = (() => {
  try {
    return JSON.parse(readFileSync(join(config.installRoot, "package.json"), "utf8")).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

const registry = new SessionRegistry(config);

/**
 * What "a restart is pending" means: derived from the commit this process
 * booted from, never remembered, so it survives reloads, new tabs and a
 * phone (#146). `null` when this checkout is not a git repository at all -
 * a global install, say - in which case the button simply never appears
 * rather than the daemon refusing to start over it.
 */
const selfUpdate = await (async () => {
  try {
    const sha = (await execGit(["rev-parse", "HEAD"], config.installRoot)).stdout.trim();
    const branch = (await execGit(["rev-parse", "--abbrev-ref", "HEAD"], config.installRoot)).stdout.trim();
    return new SelfUpdateWatcher({
      root: config.installRoot,
      bootSha: sha,
      branch,
      onChange: () => registry.emit("roster"),
    });
  } catch {
    return null;
  }
})();

/**
 * The compression proxy specialists are routed through when it is there.
 * An explicit BENCH_HEADROOM_BIN wins; otherwise whatever PATH offers; a
 * machine with neither just runs specialists direct, as it always has.
 */
const headroom = new HeadroomProxy({
  bin: config.headroomBin ?? findHeadroom(),
  port: config.headroomPort,
  logPath: join(config.home, "headroom.log"),
});
registry.setHeadroom(headroom);

/**
 * What a command actually runs against: this daemon's own HTTP server, on
 * loopback, carrying its own token - never the registry directly. Built from
 * `config` alone, so it exists (and is safe to hand to `RemoteController`)
 * before `server.listen()` below has run. Nothing calls it before then only
 * because remote is not resumed until the server is listening - a viewer's
 * presence survives a restart, so "no viewer yet" is not what guards it.
 */
const callLocal: LocalCaller = async (method, path, body) => {
  const res = await fetch(`http://127.0.0.1:${config.port}${path}`, {
    method,
    headers: {
      "x-bench-token": config.token,
      // Only a command relayed from Firestore comes through here; the power
      // routes log it as their source.
      "x-bench-relay": "remote",
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, contentType: res.headers.get("content-type") ?? "application/json", text };
};

// Exists whether or not remote has ever been turned on - it is only a file
// read away from doing anything, and `resume()` below is that read. A daemon
// with no `~/.bench/firebase.json` behaves exactly as if this were absent.
// The profile's Anthropic keys, kept current while the daemon runs - the
// cockpit's POST is the instant path on save, this is the one that works
// with no cockpit open. It lives and dies with the Google identity remote
// establishes, which is also what profile sign-in hands over.
const keySync = new KeySync({ registry, check: checkKey, usageOf: fetchUsage });

// Cloud workstations this machine can start and stop for a cockpit, from
// `~/.bench/power.json`. No file, no targets, no change (#215).
const power = new PowerHub({ entries: loadPowerConfig(config.home) });
power.checkAll();

/** The signed-in account, while there is one - what `peers` reaches the
 * developer's other machines through. */
let account: { client: FirestoreClient; uid: string } | null = null;

const remote = new RemoteController({
  home: config.home,
  apiKey: FIREBASE_WEB_CONFIG.apiKey,
  projectId: FIREBASE_WEB_CONFIG.projectId,
  version,
  listBroadcast: () => registry.list().filter((row) => row.broadcast),
  callLocal,
  power,
  // Push over a Firestore Listen stream, polling only while it is down.
  // `BENCH_REMOTE_LISTEN=0` is the way back to polling alone, for a network
  // that mangles long-lived HTTP/2 streams.
  pushListener: process.env.BENCH_REMOTE_LISTEN !== "0",
  onClient: (client, uid) => {
    account = client && uid ? { client, uid } : null;
    if (account) keySync.start(account.client, account.uid);
    else keySync.stop();
  },
});

const peers = new PeerLink({
  home: config.home,
  account: () => {
    const { machineId } = remote.state();
    return account && machineId ? { ...account, machineId } : null;
  },
  enabled: () => registry.getSettings().peerMessages,
  registry,
  projectKey: readProjectKey,
});

// A specialist needing the developer becomes a push notification on the
// devices they switched it on for - see RemoteController.notify.
registry.on("attention", (attention: Attention) => {
  const row = registry.list().find((r) => r.id === attention.id);
  if (row) void remote.notify(attention, row);
});

// Before anything reads or writes this home. A second daemon on one home is
// two rosters and two writers, and it is how an index got corrupted and a
// cockpit came up empty.
let releaseHome: () => void;
try {
  releaseHome = takeHomeLock(config.home);
  // Beside the lock and with the same lifetime: what the lock says is who is
  // running, this says how to run them again. `bench restart` reads it rather
  // than guessing at an environment it cannot see.
  writeLaunch(config.home, { pid: process.pid, cwd: process.cwd(), argv: process.argv, env: launchEnv() });
} catch (error) {
  if (!(error instanceof HomeInUse)) throw error;
  process.stderr.write(`bench: ${error.message}\n`);
  process.exit(1);
}

// The registry holds the key; the server may not read it. Composed here,
// where both are in scope, so the usage panel can be asked as that key
// without the key itself ever crossing into the server.
const server = createServer({
  config,
  registry,
  usage: usageSource({ benchKey: () => registry.getApiKey() }),
  credit: creditSource({ key: () => registry.getRouterKey() }),
  remote,
  power,
  peers,
  headroom,
  selfUpdate: selfUpdate ?? undefined,
});

// Specialists outlive the daemon: the roster comes back from disk before
// anyone can ask for it.
try {
  await registry.restore();
} catch (error) {
  if (!(error instanceof CorruptIndex)) throw error;
  // Starting anyway would show an empty cockpit and then write that emptiness
  // over the file on the first new specialist. Every specialist in there is
  // still recoverable while nothing has written to it, so nothing does.
  releaseHome();
  process.stderr.write(
    `bench: ${error.message}\n`
    + "  Your specialists are still on disk. Bench will not start rather than\n"
    + "  write over an index it could not read.\n"
    + `  Move ${error.path} aside to start with an empty bench.\n`,
  );
  process.exit(1);
}

// Started but not awaited: the proxy settling must not hold the cockpit
// hostage, and a specialist spawned before it answers simply runs direct.
// The line is printed when it settles rather than at listen, so it says
// what happened rather than what was attempted.
selfUpdate?.start();

if (registry.getSettings().headroom) {
  void headroom.start().then(() => {
    if (headroom.state === "up") {
      process.stdout.write(`bench: headroom proxy at ${headroom.url()}\n`);
    } else if (headroom.state === "absent") {
      process.stdout.write("bench: headroom not installed - specialists run direct.\n");
    } else if (headroom.state === "failed") {
      process.stdout.write(`bench: headroom failed to start (${headroom.reason ?? "unknown"}) - specialists run direct.\n`);
    } else if (headroom.state === "starting") {
      // A slow import is not a failure: the proxy is still coming up, and
      // specialists spawned before it answers simply run direct.
      process.stdout.write("bench: headroom still starting - specialists spawned before it answers run direct.\n");
    }
  });
}

// The address announcer keeps polling after listen when the network is
// still coming up; shutdown stops it beside everything else it outlives.
let announcer: { stop(): void } | undefined;

server.listen(config.port, config.host, () => {
  // Resumes a Google identity from `~/.bench/firebase.json` if remote was ever
  // turned on. Never throws - a dead or missing credential just leaves remote
  // off, the same as a fresh install. Only once listening: resuming starts the
  // bridge, and the bridge serves a viewer by calling this server - a phone
  // still watching from before a restart made that ECONNREFUSED while
  // `restore()` was filling the roster.
  void remote.resume();
  void antigravityModels(config.agyBin);

  announcer = announceCockpitUrls({
    host: config.host,
    port: config.port,
    token: config.token,
    write: (line) => process.stdout.write(`${line}\n`),
  });

  // Last, because it is the only line here that is an instruction rather
  // than a fact - and because it is the one you look for when you are done.
  process.stdout.write("bench: press q or ctrl-c to stop.\n");
});

// Children are killed deliberately so no orphaned claude processes survive
// the daemon.
let stopping = false;

const shutdown = () => {
  // A second press means the first one did not work, and arguing about it is
  // how a daemon ends up killed with -9 while it still holds the port.
  if (stopping) { releaseHome(); process.exit(1); }
  stopping = true;
  process.stdout.write("bench: stopping.\n");

  restoreTerminal();
  for (const row of registry.list()) registry.stop(row.id);
  selfUpdate?.stop();
  // Only kills a proxy this daemon spawned - a borrowed one outlives us.
  headroom.stop();
  announcer?.stop();
  server.closeSockets();

  // The sockets are gone by here in every case we know of. The timer is
  // because stopping is not a negotiation: a daemon that will not stop is
  // one that gets killed, and a killed daemon is how two of them ended up
  // writing one index.
  const giveUp = setTimeout(done, 2000);
  giveUp.unref();
  server.close(done);
};

/**
 * The lock goes last, at the moment of exit.
 *
 * Released at the top of a shutdown that then hung, it was worse than no
 * lock at all: the daemon was still there, still holding a roster, and had
 * already told the next one the home was free. Two processes, one index.
 */
function done(): void {
  clearLaunch(config.home, process.pid);
  releaseHome();
  process.exit(0);
}

const restoreTerminal = onStopKey(shutdown);

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
