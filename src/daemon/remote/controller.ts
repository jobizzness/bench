import { hostname, platform as osPlatform } from "node:os";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
  clearIdentity, loadIdentity, mintMachineId, saveIdentity, type RemoteIdentity,
} from "./identity-file.js";
import { RefreshRejected, Refresher } from "./token-refresh.js";
import { firestoreClient, type FirestoreClient } from "./firestore-rest.js";
import {
  MACHINE_STALE_MS, heartbeat, registerMachine, removeMachine, removeStaleTwins,
} from "./machine.js";
import { RemoteBridge } from "./bridge.js";
import { FirestoreListener } from "./firestore-listen.js";
import type { LocalCaller } from "./command-runner.js";
import type { RosterRow } from "../../shared/types.js";
import type { RemoteState } from "../../shared/remote.js";
import { encode } from "../../shared/remote-codec.js";
import type { PowerTargetView } from "../../shared/power.js";

export type { RemoteState } from "../../shared/remote.js";

/** How often the daemon touches `lastSeen` while remote is on. Cheap - one
 * write - and frequent enough that a phone checking "is this laptop awake"
 * gets an answer inside a couple of minutes. */
const HEARTBEAT_MS = 90_000;

/** How long a boot-time resume that could not reach Google waits before
 * trying again. The refresher's own retry only exists once a first exchange
 * has landed, so without this a daemon that boots into a network drop keeps
 * remote off for its whole life. */
const RESUME_RETRY_MS = 30_000;

export interface RemoteControllerLike {
  state(): RemoteState;
  /** Who this daemon is signed in as, and a current ID token - so it can read
   * the developer's own Storage files as them. Null with remote off. */
  storageAuth?(): { uid: string; idToken: string } | null;
  connect(refreshToken: string, uid: string, email?: string): Promise<RemoteState>;
  disconnect(): Promise<RemoteState>;
  renameMachine(name: string): Promise<RemoteState>;
}

/** What the controller needs of `PowerHub`. */
export interface PowerSource {
  enabled: boolean;
  list(): PowerTargetView[];
  onChange(listener: () => void): () => void;
}

/** Output changes by the line; Firestore is written at most this often. */
const POWER_PUBLISH_MS = 1_500;

export interface RemoteControllerOptions {
  home: string;
  apiKey: string;
  projectId: string;
  version: string;
  fetchImpl?: typeof fetch;
  heartbeatMs?: number;
  /** How long after connecting to look for this laptop's stale machine
   * documents a second time. For tests. */
  sweepRetryMs?: number;
  /** For tests: the machine name and platform this "laptop" reports as. */
  hostname?: string;
  platform?: string;
  /** The roster, filtered to broadcast - what `RemoteBridge` is allowed to
   * mirror. Absent leaves remote holding an identity but never wiring the
   * bridge, which is what every existing test that does not care about #46
   * gets by not passing it. */
  listBroadcast?: () => RosterRow[];
  /** Runs a command against this daemon's own HTTP server, on loopback, with
   * its own token - see "Routing back through the daemon's own HTTP server"
   * in the design. Required alongside `listBroadcast` for the bridge to run;
   * either alone is a daemon that can hold an identity but never carries
   * remote traffic. */
  callLocal?: LocalCaller;
  /** The power targets this machine controls (#215): published under its
   * machine document so a phone sees them while the target is off, and the
   * reason the bridge answers commands with nothing broadcast. */
  power?: PowerSource;
  /** Carry presence and commands over a Firestore `Listen` stream rather
   * than polling for them (see `firestore-listen.ts`), falling back to
   * polling whenever the stream is down. Off unless asked for, so tests that
   * build a controller never open a real gRPC connection; the daemon turns
   * it on in `index.ts`. */
  pushListener?: boolean;
  bridgeOpts?: {
    viewerPollMs?: number;
    tickMs?: number;
    now?: () => number;
    setIntervalImpl?: typeof setInterval;
    clearIntervalImpl?: typeof clearInterval;
  };
  /** An identity was established (a client and its uid) or torn down (both
   * null) - what `KeySync` hangs its Firestore polling off. */
  onClient?: (client: FirestoreClient | null, uid: string | null) => void;
}

/**
 * Everything this ticket adds up to: one Google identity, held across
 * restarts, kept fresh, and announced as one machine document.
 *
 * Composed once in `index.ts` and handed to the server - the routes in
 * `server.ts` only ever call these four methods, never the modules
 * underneath directly, so the state machine (connected, mid-refresh, revoked)
 * lives in exactly one place.
 */
export class RemoteController implements RemoteControllerLike {
  private identity: RemoteIdentity | null = null;
  private refresher: Refresher | null = null;
  private client: FirestoreClient | null = null;
  private machineName: string | null = null;
  private error: string | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private powerTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribePower: (() => void) | null = null;
  private powerWrites: Promise<unknown> = Promise.resolve();
  private bridge: RemoteBridge | null = null;
  private resumeTimer: ReturnType<typeof setTimeout> | null = null;
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly hostnameValue: string;
  private readonly platformValue: string;

  constructor(private opts: RemoteControllerOptions) {
    this.hostnameValue = opts.hostname ?? hostname();
    this.platformValue = opts.platform ?? osPlatform();
  }

  state(): RemoteState {
    return {
      connected: this.refresher !== null && this.error === null,
      uid: this.identity?.uid ?? null,
      email: this.identity?.email ?? null,
      machineId: this.identity?.machineId ?? null,
      machineName: this.machineName,
      platform: this.identity ? this.platformValue : null,
      tokenExpiresAt: this.refresher?.expiresAt() ?? null,
      error: this.error,
    };
  }

  /** Read the identity file, if there is one, and resume as it - called once
   * at daemon boot. Does not throw: a dead or missing credential just leaves
   * remote off, the same as if it had never been turned on. */
  async resume(): Promise<void> {
    const identity = loadIdentity(this.opts.home);
    if (identity === null) return;
    try {
      await this.establish(identity);
    } catch (error) {
      const firstFailure = this.error === null;
      this.error = describeFailure(error);
      // A rejected token needs a sign-in, not another attempt. Anything else
      // is the network, which says nothing about the identity on file.
      if (!(error instanceof RefreshRejected)) {
        if (firstFailure) {
          process.stderr.write(`bench: remote could not connect, retrying every ${RESUME_RETRY_MS / 1000}s: ${String(error)}\n`);
        }
        this.resumeTimer = setTimeout(() => {
          this.resumeTimer = null;
          void this.resume();
        }, RESUME_RETRY_MS);
        this.resumeTimer.unref?.();
      }
    }
  }

  async connect(refreshToken: string, uid: string, email?: string): Promise<RemoteState> {
    // Reusing the machine id already on file for this uid is what makes a
    // restart, not a re-sign-in that happens to answer the same question,
    // fail to mint a second machine - see the acceptance criterion for it.
    const onFile = loadIdentity(this.opts.home);
    const machineId = onFile?.uid === uid ? onFile.machineId : mintMachineId();

    await this.establish({ uid, refreshToken, machineId, ...(email ? { email } : {}) });
    return this.state();
  }

  /**
   * Ask for a push notification: a request document the `sendBenchPush`
   * Cloud Function (functions/) turns into FCM messages for every device the
   * developer switched notifications on for, skipping any that has this tab
   * open. Only broadcast tabs - the ones the web cockpit can open when the
   * notification is tapped. Retried once: this machine's path to Firestore
   * drops now and then, and a missed "it needs you" is the failure that
   * matters here. Never throws.
   */
  async notify(attention: { id: string; kind: string; summary: string }, row: RosterRow): Promise<void> {
    if (!row.broadcast) return;
    const write = async () => {
      if (!this.client || !this.identity) return;
      const { uid, machineId } = this.identity;
      await this.client.set(`users/${uid}/machines/${machineId}/notify/${randomUUID()}`, {
        sessionId: row.id,
        kind: attention.kind,
        title: `${row.label} · ${basename(row.project)}`,
        body: attention.summary,
        at: Date.now(),
      });
    };
    try {
      await write();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      await write().catch((error: unknown) => {
        process.stderr.write(`bench: could not send a push notification for ${row.label}: ${String(error)}\n`);
      });
    }
  }

  storageAuth(): { uid: string; idToken: string } | null {
    const idToken = this.refresher?.idToken() ?? null;
    return this.identity && idToken ? { uid: this.identity.uid, idToken } : null;
  }

  async disconnect(): Promise<RemoteState> {
    if (this.identity && this.client) {
      const { uid, machineId } = this.identity;
      const client = this.client;
      // Everything that writes under the machine stops first, or it puts back
      // what is about to be deleted.
      this.stopTimers();
      this.stopPublishingPower();
      await Promise.all([this.bridge?.halt(), this.powerWrites]);
      // `bench remote off` per the design: the machine's whole subtree, its
      // own document last. Once more if the first attempt fails: the identity
      // file is about to go, and with it this daemon's only record of the id.
      // If both fail the document stays, and the next sign-in on this laptop
      // finds it by hostname and removes all of it - see `removeStaleTwins`
      // (#213).
      await removeMachine(client, uid, machineId)
        .catch(() => removeMachine(client, uid, machineId))
        .catch((error: unknown) => {
          // The local side of "off" still has to happen even if the network
          // does not cooperate.
          process.stderr.write(`bench: could not remove this machine's documents while turning remote off: ${String(error)}\n`);
        });
    }
    this.teardown();
    clearIdentity(this.opts.home);
    return this.state();
  }

  private startPublishingPower(identity: RemoteIdentity): void {
    const power = this.opts.power;
    const client = this.client;
    if (!power?.enabled || client === null) return;
    const publish = () => {
      this.powerTimer = null;
      const write = client.set(`users/${identity.uid}/machines/${identity.machineId}/power/state`, {
        payload: encode(power.list()), at: Date.now(),
      }).catch(() => { /* The next change, or the next heartbeat, publishes again. */ });
      // Resolved to nothing, or each write would keep all the ones before it.
      this.powerWrites = Promise.all([this.powerWrites, write]).then(() => {});
    };
    const soon = () => { this.powerTimer ??= setTimeout(publish, POWER_PUBLISH_MS); };
    this.unsubscribePower = power.onChange(soon);
    publish();
  }

  private stopPublishingPower(): void {
    this.unsubscribePower?.();
    this.unsubscribePower = null;
    if (this.powerTimer) clearTimeout(this.powerTimer);
    this.powerTimer = null;
  }

  async renameMachine(name: string): Promise<RemoteState> {
    if (this.identity === null || this.client === null) {
      throw new Error("remote is not on");
    }
    this.machineName = name;
    await heartbeat(this.client, this.identity.uid, this.identity.machineId, name, this.platformValue, this.opts.version, this.hostnameValue);
    return this.state();
  }

  /** Stop the refresher and the heartbeat, in memory only - used both by a
   * deliberate disconnect and by a revoked refresh token, which needs the
   * same cleanup without touching the file (there is nothing on disk worth
   * saving from a dead token, but a revocation is not "forget me", so it
   * leaves the file for a diagnostic and lets the next sign-in overwrite it). */
  private teardown(): void {
    this.stopTimers();
    this.refresher?.stop();
    this.refresher = null;
    this.client = null;
    this.bridge?.stop();
    this.bridge = null;
    this.stopPublishingPower();
    this.identity = null;
    this.machineName = null;
    this.opts.onClient?.(null, null);
  }

  private stopTimers(): void {
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
    if (this.sweepTimer) clearTimeout(this.sweepTimer);
    this.sweepTimer = null;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private async establish(identity: RemoteIdentity): Promise<void> {
    // A second `connect()` while already on - reconnecting the same account,
    // or a stray double click - must not leave the previous refresher and
    // heartbeat running behind the new one.
    this.teardown();

    const refresher = new Refresher({
      apiKey: this.opts.apiKey,
      fetchImpl: this.opts.fetchImpl,
      onRotated: (refreshToken) => {
        this.identity = { ...identity, refreshToken };
        saveIdentity(this.opts.home, this.identity);
      },
      onRejected: (rejected) => {
        this.error = describeFailure(rejected);
        this.teardown();
      },
    });

    // Thrown here - the initial exchange - is the caller's problem: a
    // `connect()` with a bad refresh token should answer the HTTP request
    // with a 400, not silently leave remote half-on.
    await refresher.start(identity.refreshToken);

    this.error = null;
    this.identity = identity;
    this.refresher = refresher;
    this.client = firestoreClient({
      projectId: this.opts.projectId,
      idToken: () => refresher.idToken(),
      fetchImpl: this.opts.fetchImpl,
    });

    // Both have to be supplied for the bridge to run at all - a daemon can
    // hold an identity with neither wired up (every test that predates #46,
    // and any caller that only wants the identity slice from #45).
    if (this.opts.listBroadcast && this.opts.callLocal) {
      this.bridge = new RemoteBridge({
        client: this.client,
        uid: identity.uid,
        machineId: identity.machineId,
        listBroadcast: this.opts.listBroadcast,
        serveWithoutBroadcast: () => this.opts.power?.enabled === true,
        callLocal: this.opts.callLocal,
        sweepLeftovers: true,
        ...(this.opts.pushListener ? {
          listen: (targets, onChange) => new FirestoreListener({
            projectId: this.opts.projectId,
            idToken: () => refresher.idToken(),
            targets,
            onChange,
            warn: (message) => { process.stderr.write(message); },
          }),
        } : {}),
        ...this.opts.bridgeOpts,
      });
      this.bridge.start();
    }

    this.startPublishingPower(identity);
    saveIdentity(this.opts.home, identity);

    try {
      // A rename that happened before this restart is still the name the
      // developer chose - read it back rather than stamping the hostname
      // over it on every reconnect.
      const existing = await this.client.get(`users/${identity.uid}/machines/${identity.machineId}`);
      this.machineName = typeof existing?.name === "string" ? existing.name : this.hostnameValue;
      await registerMachine(this.client, identity.uid, identity.machineId, {
        name: this.machineName,
        platform: this.platformValue,
        version: this.opts.version,
        lastSeen: Date.now(),
        host: this.hostnameValue,
      });
    } catch (error) {
      // The ID token is good - refresher.start() above already proved that -
      // so this is only the bookkeeping write failing to land, not a reason
      // to call remote off. The heartbeat retries on its own schedule and
      // catches the machine document up once Firestore is reachable again.
      this.machineName ??= this.hostnameValue;
      process.stderr.write(`bench: could not register this machine yet: ${String(error)}\n`);
    }

    // Twice: now, and again once a document this laptop's previous daemon
    // was still heartbeating a moment ago has had time to go stale. A quick
    // restart with a lost identity file is the case the second pass is for.
    await this.sweepTwins();
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      void this.sweepTwins();
    }, this.opts.sweepRetryMs ?? MACHINE_STALE_MS + HEARTBEAT_MS);
    this.sweepTimer.unref?.();

    const interval = this.opts.heartbeatMs ?? HEARTBEAT_MS;
    this.heartbeatTimer = setInterval(() => { void this.beat(); }, interval);
    this.heartbeatTimer.unref?.();

    process.stdout.write(
      `bench: remote connected as ${identity.uid.slice(0, 8)}…, `
      + `machine ${identity.machineId.slice(0, 8)}…, `
      + `token expires ${new Date(refresher.expiresAt()!).toISOString()}\n`,
    );

    this.opts.onClient?.(this.client, identity.uid);
  }

  /** This laptop's earlier machine documents, removed - see
   * `removeStaleTwins` (#213). Never throws: a sweep that cannot reach
   * Firestore leaves the cockpit no worse than before, and the client
   * dedupes the rows either way. */
  private async sweepTwins(): Promise<void> {
    if (this.identity === null || this.client === null) return;
    try {
      const removed = await removeStaleTwins(this.client, this.identity.uid, {
        machineId: this.identity.machineId, host: this.hostnameValue, platform: this.platformValue,
      });
      if (removed.length > 0) {
        process.stdout.write(`bench: removed ${removed.length} stale machine document(s) this laptop left behind\n`);
      }
    } catch (error) {
      process.stderr.write(`bench: could not check for stale machine documents: ${String(error)}\n`);
    }
  }

  private async beat(): Promise<void> {
    if (this.identity === null || this.client === null || this.machineName === null) return;
    try {
      await heartbeat(this.client, this.identity.uid, this.identity.machineId, this.machineName, this.platformValue, this.opts.version, this.hostnameValue);
    } catch {
      // A missed heartbeat is not remote going off - the refresher is the
      // thing that decides that, and it has its own retry.
    }
  }
}

/** Only a dead refresh token is "sign in again" - anything else reaching
 * here is a network or Firestore failure during the initial exchange, which
 * is worth naming but not the same claim. */
function describeFailure(error: unknown): string {
  if (error instanceof RefreshRejected) return "remote is off, sign in again";
  return `remote could not connect: ${String(error instanceof Error ? error.message : error)}`;
}
