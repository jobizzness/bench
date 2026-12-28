import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RemoteController } from "../src/daemon/remote/controller.js";
import { loadIdentity, saveIdentity } from "../src/daemon/remote/identity-file.js";

const EXCHANGE_OK = { id_token: "id-1", refresh_token: "rt-1", expires_in: "3600", user_id: "u1" };

interface Doc { fields: Record<string, unknown> }

/** A tiny in-memory Firestore, just enough for the controller's own tests -
 * PATCH stores, GET reads, DELETE removes. Good enough to prove machine
 * registration and rename without a network. */
function fakeBackend() {
  const docs = new Map<string, Doc>();
  const calls: Array<{ url: string; method: string }> = [];

  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (url.includes("securetoken.googleapis.com")) {
      const params = new URLSearchParams(String(init?.body));
      if (params.get("refresh_token") === "dead") {
        return new Response(JSON.stringify({ error: { message: "TOKEN_EXPIRED" } }), { status: 400 });
      }
      return new Response(JSON.stringify(EXCHANGE_OK), { status: 200 });
    }

    const method = init?.method ?? "GET";
    calls.push({ url, method });
    const path = url.split("/documents/")[1];

    if (method === "PATCH") {
      const body = JSON.parse(String(init?.body));
      docs.set(path, body);
      return new Response("{}", { status: 200 });
    }
    if (method === "DELETE") {
      docs.delete(path);
      return new Response("{}", { status: 200 });
    }
    const doc = docs.get(path);
    if (doc) return new Response(JSON.stringify(doc), { status: 200 });
    // A collection: its direct children, as a REST list answers.
    const children = [...docs].filter(([p]) => p.startsWith(path + "/") && !p.slice(path.length + 1).includes("/"));
    if (children.length > 0) {
      return new Response(JSON.stringify({
        documents: children.map(([p, d]) => ({ name: `projects/x/databases/(default)/documents/${p}`, fields: d.fields })),
      }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;

  return { fetchImpl, docs, calls };
}

async function home(): Promise<string> {
  return mkdtemp(join(tmpdir(), "bench-remote-ctrl-"));
}

function controller(dir: string, fetchImpl: typeof fetch, over: Partial<ConstructorParameters<typeof RemoteController>[0]> = {}) {
  return new RemoteController({
    home: dir, apiKey: "key", projectId: "bench-cockpit", version: "0.1.0",
    fetchImpl, hostname: "dev-laptop", platform: "darwin",
    ...over,
  });
}

describe("connecting", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("reports off before anything has connected", async () => {
    const { fetchImpl } = fakeBackend();
    const remote = controller(await home(), fetchImpl);
    expect(remote.state().connected).toBe(false);
  });

  it("becomes connected, and writes the identity file, once signed in", async () => {
    const dir = await home();
    const { fetchImpl, docs } = fakeBackend();
    const remote = controller(dir, fetchImpl);

    const state = await remote.connect("rt-0", "u1");

    expect(state.connected).toBe(true);
    expect(state.uid).toBe("u1");
    expect(state.tokenExpiresAt).toBeGreaterThan(Date.now());
    expect(loadIdentity(dir)?.uid).toBe("u1");
    expect(docs.has("users/u1/machines/" + state.machineId)).toBe(true);
  });

  it("is mode 0600 on disk, the same treatment as ~/.bench/token", async () => {
    const dir = await home();
    const { fetchImpl } = fakeBackend();
    await controller(dir, fetchImpl).connect("rt-0", "u1");
    const mode = (await stat(join(dir, "firebase.json"))).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("defaults the machine name to the hostname", async () => {
    const { fetchImpl } = fakeBackend();
    const remote = controller(await home(), fetchImpl);
    const state = await remote.connect("rt-0", "u1");
    expect(state.machineName).toBe("dev-laptop");
  });

  it("rejects connect() with a bad refresh token rather than leaving remote half-on", async () => {
    const remote = controller(await home(), fakeBackend().fetchImpl);
    await expect(remote.connect("dead", "u1")).rejects.toThrow();
    expect(remote.state().connected).toBe(false);
  });
});

describe("restarting the daemon", () => {
  it("resumes without a second sign-in, using the identity file", async () => {
    const dir = await home();
    const backend = fakeBackend();
    await controller(dir, backend.fetchImpl).connect("rt-0", "u1");

    const restarted = controller(dir, backend.fetchImpl);
    await restarted.resume();

    expect(restarted.state().connected).toBe(true);
    expect(restarted.state().uid).toBe("u1");
  });

  it("does not mint a second machine id on resume", async () => {
    const dir = await home();
    const backend = fakeBackend();
    const first = await controller(dir, backend.fetchImpl).connect("rt-0", "u1");

    const restarted = controller(dir, backend.fetchImpl);
    await restarted.resume();

    expect(restarted.state().machineId).toBe(first.machineId);
  });

  it("does not mint a second machine id when the same account signs in again without restarting", async () => {
    const dir = await home();
    const backend = fakeBackend();
    const remote = controller(dir, backend.fetchImpl);
    const first = await remote.connect("rt-0", "u1");
    const second = await remote.connect("rt-0", "u1");
    expect(second.machineId).toBe(first.machineId);
  });

  it("does nothing, and is not an error, when there is no identity file to resume", async () => {
    const remote = controller(await home(), fakeBackend().fetchImpl);
    await expect(remote.resume()).resolves.toBeUndefined();
    expect(remote.state().connected).toBe(false);
  });
});

describe("two machines under one account", () => {
  it("register as two distinct machine documents", async () => {
    const dir1 = await home();
    const dir2 = await home();
    const backend = fakeBackend();

    const laptop1 = await controller(dir1, backend.fetchImpl, { hostname: "laptop-1" }).connect("rt-0", "u1");
    const laptop2 = await controller(dir2, backend.fetchImpl, { hostname: "laptop-2" }).connect("rt-0", "u1");

    expect(laptop1.machineId).not.toBe(laptop2.machineId);
    expect(backend.docs.has("users/u1/machines/" + laptop1.machineId)).toBe(true);
    expect(backend.docs.has("users/u1/machines/" + laptop2.machineId)).toBe(true);
  });
});

describe("a revoked refresh token", () => {
  it("surfaces as an error rather than throwing out of resume()", async () => {
    const dir = await home();
    const backend = fakeBackend();
    // A file left behind by a refresh token the account has since revoked.
    const { saveIdentity } = await import("../src/daemon/remote/identity-file.js");
    saveIdentity(dir, { uid: "u1", refreshToken: "dead", machineId: "m1" });

    const remote = controller(dir, backend.fetchImpl);
    await remote.resume();

    expect(remote.state().connected).toBe(false);
    expect(remote.state().error).toBe("remote is off, sign in again");
  });

  it("does not crash-loop: no further exchange attempts once rejected", async () => {
    vi.useFakeTimers();
    const dir = await home();
    let exchanges = 0;
    const fetchImpl = (async (url: string) => {
      if (url.includes("securetoken")) {
        exchanges += 1;
        return exchanges === 1
          ? new Response(JSON.stringify(EXCHANGE_OK), { status: 200 })
          : new Response(JSON.stringify({ error: { message: "TOKEN_EXPIRED" } }), { status: 400 });
      }
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    const remote = controller(dir, fetchImpl, { heartbeatMs: 1000 });
    await remote.connect("rt-0", "u1");
    expect(exchanges).toBe(1);

    await vi.advanceTimersByTimeAsync(55 * 60 * 1000);
    expect(remote.state().connected).toBe(false);
    expect(remote.state().error).toBe("remote is off, sign in again");

    const after = exchanges;
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(exchanges).toBe(after);
    vi.useRealTimers();
  });
});

describe("a network failure while resuming at boot", () => {
  afterEach(() => { vi.useRealTimers(); });

  /** `fakeBackend`, except securetoken can be taken off the network - the
   * daemon booting before Wi-Fi is back, or into one of its drops. */
  function flakyBackend() {
    const backend = fakeBackend();
    const net = { online: false, exchanges: 0 };
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (url.includes("securetoken")) {
        net.exchanges += 1;
        if (!net.online) throw new TypeError("fetch failed");
      }
      return (backend.fetchImpl as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
    }) as unknown as typeof fetch;
    return { fetchImpl, net };
  }

  it("keeps trying, and connects once securetoken answers, without a restart", async () => {
    vi.useFakeTimers();
    const dir = await home();
    saveIdentity(dir, { uid: "u1", refreshToken: "rt-0", machineId: "m1" });
    const { fetchImpl, net } = flakyBackend();
    const remote = controller(dir, fetchImpl);

    await remote.resume();
    expect(remote.state().connected).toBe(false);
    expect(remote.state().error).toMatch(/could not reach securetoken/);

    net.online = true;
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    expect(remote.state().connected).toBe(true);
    expect(remote.state().machineId).toBe("m1");
  });

  it("stops trying once remote is turned off", async () => {
    vi.useFakeTimers();
    const dir = await home();
    saveIdentity(dir, { uid: "u1", refreshToken: "rt-0", machineId: "m1" });
    const { fetchImpl, net } = flakyBackend();
    const remote = controller(dir, fetchImpl);

    await remote.resume();
    await remote.disconnect();
    const after = net.exchanges;
    net.online = true;
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

    expect(net.exchanges).toBe(after);
    expect(remote.state().connected).toBe(false);
  });

  it("does not retry a refresh token Google rejected - that one needs a sign-in, not patience", async () => {
    vi.useFakeTimers();
    const dir = await home();
    saveIdentity(dir, { uid: "u1", refreshToken: "dead", machineId: "m1" });
    const { fetchImpl, net } = flakyBackend();
    net.online = true;
    const remote = controller(dir, fetchImpl);

    await remote.resume();
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

    expect(net.exchanges).toBe(1);
    expect(remote.state().error).toBe("remote is off, sign in again");
  });
});

describe("renaming this machine", () => {
  it("updates the name Settings shows, and the machine document", async () => {
    const dir = await home();
    const backend = fakeBackend();
    const remote = controller(dir, backend.fetchImpl);
    const connected = await remote.connect("rt-0", "u1");

    const renamed = await remote.renameMachine("kitchen table");

    expect(renamed.machineName).toBe("kitchen table");
    const doc = backend.docs.get("users/u1/machines/" + connected.machineId);
    expect((doc as any)?.fields.name.stringValue).toBe("kitchen table");
  });

  it("a rename survives a restart - resume reads the name back rather than resetting it to the hostname", async () => {
    const dir = await home();
    const backend = fakeBackend();
    const first = controller(dir, backend.fetchImpl);
    await first.connect("rt-0", "u1");
    await first.renameMachine("kitchen table");

    const restarted = controller(dir, backend.fetchImpl);
    await restarted.resume();

    expect(restarted.state().machineName).toBe("kitchen table");
  });

  it("refuses to rename when remote is off", async () => {
    const remote = controller(await home(), fakeBackend().fetchImpl);
    await expect(remote.renameMachine("x")).rejects.toThrow();
  });
});

describe("whoever asked for the Firestore client", () => {
  it("receives it once connected, and loses it on disconnect", async () => {
    const handed: Array<{ client: unknown; uid: string | null }> = [];
    const remote = controller(await home(), fakeBackend().fetchImpl, {
      onClient: (client, uid) => handed.push({ client, uid }),
    });

    await remote.connect("rt-0", "u1");
    expect(handed.at(-1)?.uid).toBe("u1");
    expect(handed.at(-1)?.client).not.toBeNull();

    await remote.disconnect();
    expect(handed.at(-1)).toEqual({ client: null, uid: null });
  });

  it("loses it when the refresh token is rejected", async () => {
    vi.useFakeTimers();
    const dir = await home();
    let exchanges = 0;
    const fetchImpl = (async (url: string) => {
      if (url.includes("securetoken")) {
        exchanges += 1;
        return exchanges === 1
          ? new Response(JSON.stringify(EXCHANGE_OK), { status: 200 })
          : new Response(JSON.stringify({ error: { message: "TOKEN_EXPIRED" } }), { status: 400 });
      }
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    const handed: Array<{ client: unknown; uid: string | null }> = [];
    const remote = controller(dir, fetchImpl, {
      heartbeatMs: 1000,
      onClient: (client, uid) => handed.push({ client, uid }),
    });
    await remote.connect("rt-0", "u1");
    expect(handed.at(-1)?.uid).toBe("u1");

    await vi.advanceTimersByTimeAsync(55 * 60 * 1000);
    expect(handed.at(-1)).toEqual({ client: null, uid: null });
    vi.useRealTimers();
  });
});

describe("turning remote off", () => {
  it("clears the local file, removes the machine document, and reports off", async () => {
    const dir = await home();
    const backend = fakeBackend();
    const remote = controller(dir, backend.fetchImpl);
    const connected = await remote.connect("rt-0", "u1");

    const state = await remote.disconnect();

    expect(state.connected).toBe(false);
    expect(loadIdentity(dir)).toBeNull();
    expect(backend.docs.has("users/u1/machines/" + connected.machineId)).toBe(false);
  });

  it("still clears local state even when the machine document cannot be reached", async () => {
    const dir = await home();
    const backend = fakeBackend();
    let broken = false;
    const flaky = (async (url: string, init?: RequestInit) => {
      if (broken && !url.includes("securetoken")) throw new Error("offline");
      return (backend.fetchImpl as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
    }) as unknown as typeof fetch;

    const remote = controller(dir, flaky);
    const connected = await remote.connect("rt-0", "u1");
    broken = true;

    const state = await remote.disconnect();

    expect(state.connected).toBe(false);
    expect(loadIdentity(dir)).toBeNull();
    // Firestore still has the document - deregistering it could not reach the
    // network, and "off" locally still had to happen anyway.
    expect(backend.docs.has("users/u1/machines/" + connected.machineId)).toBe(true);
  });
});

describe("a laptop that lost its identity file (#213)", () => {
  /** Ages a stored machine document, as if its daemon stopped beating `ms` ago. */
  function age(docs: Map<string, Doc>, path: string, ms: number): void {
    const doc = docs.get(path) as { fields: Record<string, unknown> };
    doc.fields.lastSeen = { integerValue: String(Date.now() - ms) };
  }

  it("re-signing in leaves one machine document, not two - and takes the old mirror with it", async () => {
    const dir = await home();
    const backend = fakeBackend();
    const first = await controller(dir, backend.fetchImpl).connect("rt-0", "u1");
    const old = "users/u1/machines/" + first.machineId;
    backend.docs.set(old + "/mirror/roster", { fields: { payload: { stringValue: "[]" } } });
    age(backend.docs, old, 14 * 60_000);

    // The identity file is gone, so this daemon has no idea which id it had.
    const fresh = await home();
    const second = await controller(fresh, backend.fetchImpl).connect("rt-0", "u1");

    expect(second.machineId).not.toBe(first.machineId);
    const machines = [...backend.docs.keys()].filter((p) => /^users\/u1\/machines\/[^/]+$/.test(p));
    expect(machines).toEqual(["users/u1/machines/" + second.machineId]);
    expect(backend.docs.has(old + "/mirror/roster")).toBe(false);
  });

  it("leaves a different laptop with the same hostname alone while it is running", async () => {
    const backend = fakeBackend();
    const other = await controller(await home(), backend.fetchImpl).connect("rt-0", "u1");
    const mine = await controller(await home(), backend.fetchImpl).connect("rt-0", "u1");

    expect(backend.docs.has("users/u1/machines/" + other.machineId)).toBe(true);
    expect(backend.docs.has("users/u1/machines/" + mine.machineId)).toBe(true);
  });

  it("leaves a stale machine with a different hostname alone", async () => {
    const backend = fakeBackend();
    const other = await controller(await home(), backend.fetchImpl, { hostname: "desktop" }).connect("rt-0", "u1");
    age(backend.docs, "users/u1/machines/" + other.machineId, 60 * 60_000);
    await controller(await home(), backend.fetchImpl).connect("rt-0", "u1");

    expect(backend.docs.has("users/u1/machines/" + other.machineId)).toBe(true);
  });

  it("looks again once the old document has had time to go stale", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const backend = fakeBackend();
      const first = await controller(await home(), backend.fetchImpl).connect("rt-0", "u1");
      const old = "users/u1/machines/" + first.machineId;
      // A quick restart: the old document is still fresh when the new daemon connects.
      await controller(await home(), backend.fetchImpl, { sweepRetryMs: 1_000 }).connect("rt-0", "u1");
      expect(backend.docs.has(old)).toBe(true);

      age(backend.docs, old, 10 * 60_000);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(backend.docs.has(old)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("turning remote off when the first delete fails (#213)", () => {
  it("tries the machine document once more before letting the identity go", async () => {
    const dir = await home();
    const backend = fakeBackend();
    let failures = 1;
    const flaky = (async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE" && /machines\/[^/]+$/.test(url) && failures > 0) {
        failures -= 1;
        throw new Error("blip");
      }
      return (backend.fetchImpl as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
    }) as unknown as typeof fetch;

    const remote = controller(dir, flaky);
    const connected = await remote.connect("rt-0", "u1");
    await remote.disconnect();

    expect(loadIdentity(dir)).toBeNull();
    expect(backend.docs.has("users/u1/machines/" + connected.machineId)).toBe(false);
  });
});

describe("publishing power targets (#215)", () => {
  afterEach(() => { vi.useRealTimers(); });

  const source = (targets: unknown[]) => {
    const listeners = new Set<() => void>();
    return {
      enabled: targets.length > 0,
      list: () => targets as never,
      onChange: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
      fire: () => listeners.forEach((l) => l()),
      count: () => listeners.size,
    };
  };

  it("writes the targets under its machine document, and again when they change", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { fetchImpl, docs } = fakeBackend();
    const power = source([{ name: "workstation", state: "off" }]);
    const state = await controller(await home(), fetchImpl, { power }).connect("rt-0", "u1");
    const path = `users/u1/machines/${state.machineId}/power/state`;
    expect(JSON.parse(String((docs.get(path)!.fields.payload as { stringValue: string }).stringValue))[0].name).toBe("workstation");

    docs.delete(path);
    power.fire();
    expect(docs.has(path)).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(docs.has(path)).toBe(true);
  });

  it("publishes nothing with no targets, and stops listening on disconnect", async () => {
    const { fetchImpl, docs } = fakeBackend();
    const none = source([]);
    const off = await controller(await home(), fetchImpl, { power: none }).connect("rt-0", "u1");
    expect([...docs.keys()].some((k) => k.endsWith("/power/state"))).toBe(false);
    expect(none.count()).toBe(0);
    expect(off.connected).toBe(true);

    const some = source([{ name: "w" }]);
    const remote = controller(await home(), fetchImpl, { power: some });
    await remote.connect("rt-0", "u1");
    expect(some.count()).toBe(1);
    await remote.disconnect();
    expect(some.count()).toBe(0);
  });
});

describe("turning remote off (#241)", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("leaves no document under the machine, with a power target and a command still running", async () => {
    const backend = fakeBackend();
    let answer!: () => void;
    const held = new Promise<void>((r) => { answer = r; });
    let running = false;
    const power = {
      enabled: true,
      list: () => [{ name: "workstation", state: "off" }] as never,
      onChange: () => () => {},
    };
    let tick!: () => void;
    const remote = controller(await home(), backend.fetchImpl, {
      power,
      listBroadcast: () => [],
      callLocal: async () => { running = true; await held; return { status: 200, contentType: "application/json", text: "{}" }; },
      bridgeOpts: {
        setIntervalImpl: ((fn: () => void) => { tick ??= fn; return { unref: () => {} }; }) as never,
        clearIntervalImpl: (() => {}) as never,
      },
    });
    const { machineId } = await remote.connect("rt-0", "u1");
    const base = `users/u1/machines/${machineId}`;
    for (const path of ["presence/state", "results/r1", "mirror/roster", "notify/n1"]) {
      backend.docs.set(`${base}/${path}`, { fields: {} });
    }
    backend.docs.set(`${base}/commands/c1`, { fields: {
      method: { stringValue: "POST" }, path: { stringValue: "/api/power/workstation/start" },
      body: { stringValue: "" }, at: { integerValue: String(Date.now()) },
    } });
    backend.docs.set(`${base}/presence/state`, { fields: { viewers: { mapValue: { fields: { phone: { mapValue: { fields: {
      at: { integerValue: String(Date.now()) }, watching: { stringValue: "" },
    } } } } } } } });
    tick();
    await vi.waitFor(() => expect(running).toBe(true));
    expect(backend.docs.has(`${base}/power/state`)).toBe(true);

    await remote.disconnect();
    answer();
    await new Promise((r) => setTimeout(r, 30));

    expect([...backend.docs.keys()].filter((k) => k.startsWith(base))).toEqual([]);
  });
});
