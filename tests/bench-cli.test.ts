import { describe, it, expect, afterEach } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer, type Server } from "node:http";
import { join } from "node:path";

const exec = promisify(execFile);

/** A stand-in for the daemon: enough of `/api/roster` and `/api/sessions`
 * for `bench new` to resolve its own project and open a tab. Remembers the
 * body of the last `/api/sessions` POST so a test can inspect what model
 * `bench new` decided to forward. */
/** `closeResponse` lets a test make the fake `/close` endpoint answer the way
 * the real daemon would for a dirty worktree (409 + counts) instead of the
 * default clean-close 200. */
async function fakeDaemon(opts: {
  closeStatus?: number;
  closeBody?: any;
  messageBody?: any;
  thread?: any[];
} = {}): Promise<{
  url: string; lastBody: () => any; closed: () => string[]; close: () => Promise<void>;
  remoteOffCalls: () => number;
}> {
  let lastBody: any;
  const closedIds: string[] = [];
  let remoteOffCalls = 0;
  const server: Server = createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      if (req.url === "/api/roster") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ rows: [
          { id: "sess-parent", label: "parent", project: "proj-1", status: "idle", detail: "", createdBy: null },
          { id: "sess-child", label: "child", project: "proj-1", status: "idle", detail: "", createdBy: "sess-parent" },
          { id: "sess-other", label: "other", project: "proj-1", status: "idle", detail: "", createdBy: null },
        ] }));
        return;
      }
      if (req.url?.endsWith("/message") && req.method === "POST") {
        lastBody = JSON.parse(data);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(opts.messageBody ?? { ok: true }));
        return;
      }
      if (req.url === "/api/peers/tell" && req.method === "POST") {
        lastBody = JSON.parse(data);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ label: "web", machine: "Tower" }));
        return;
      }
      if (req.url?.startsWith("/api/peers/roster")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ machines: [
          { id: "t", name: "Tower", tabs: [{ id: "x", label: "web", model: "opus", status: "working", address: "web@tower" }] },
          { id: "o", name: "Old", tabs: [], note: "asleep" },
        ] }));
        return;
      }
      if (req.url === "/api/publish" && req.method === "POST") {
        lastBody = JSON.parse(data);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ url: "https://example.test/link", name: "report.html", bytes: 10 }));
        return;
      }
      if (req.url?.endsWith("/thread") && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ entries: opts.thread ?? [] }));
        return;
      }
      if (req.url === "/api/sessions" && req.method === "POST") {
        lastBody = JSON.parse(data);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "sess-child" }));
        return;
      }
      const closeMatch = req.url?.match(/^\/api\/sessions\/([^/]+)\/close$/);
      if (closeMatch && req.method === "POST") {
        closedIds.push(closeMatch[1]);
        res.writeHead(opts.closeStatus ?? 200, { "content-type": "application/json" });
        res.end(JSON.stringify(opts.closeBody ?? { ok: true }));
        return;
      }
      if (req.url === "/api/remote" && req.method === "DELETE") {
        remoteOffCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ connected: false, uid: null, email: null, machineId: null, machineName: null, platform: null, tokenExpiresAt: null, error: null }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    lastBody: () => lastBody,
    closed: () => closedIds,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    remoteOffCalls: () => remoteOffCalls,
  };
}

async function runBench(env: Record<string, string | undefined>, args: string[]) {
  return exec("npx", ["tsx", join(process.cwd(), "src/cli/bench.ts"), ...args], {
    env: { ...process.env, ...env },
  });
}

async function runBenchNew(env: Record<string, string | undefined>, args: string[]) {
  return runBench(env, ["new", ...args]);
}

describe("bench new", () => {
  let daemon: Awaited<ReturnType<typeof fakeDaemon>>;

  afterEach(async () => {
    await daemon?.close();
  });

  it("forwards the parent's model when the parent is on an auto router", async () => {
    daemon = await fakeDaemon();
    await runBenchNew(
      { BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent", BENCH_SELF_MODEL: "openrouter/auto" },
      ["implementer", "--as", "implementer"],
    );

    expect(daemon.lastBody().model).toBe("openrouter/auto");
  });

  it("sends nothing when the parent is pinned to a model, so the role decides", async () => {
    daemon = await fakeDaemon();
    await runBenchNew(
      { BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent", BENCH_SELF_MODEL: "opus" },
      ["implementer", "--as", "implementer"],
    );

    expect(daemon.lastBody().model).toBeUndefined();
  });

  it("sends nothing when the parent never said what it is", async () => {
    daemon = await fakeDaemon();
    await runBenchNew(
      { BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent", BENCH_SELF_MODEL: undefined },
      ["implementer", "--as", "implementer"],
    );

    expect(daemon.lastBody().model).toBeUndefined();
  });

  it("says which specialist is asking, so a tab it opens can be held for review", async () => {
    daemon = await fakeDaemon();
    await runBenchNew(
      { BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent" },
      ["implementer", "--as", "implementer"],
    );

    expect(daemon.lastBody().createdBy).toBe("sess-parent");
  });
});

describe("bench tell", () => {
  let daemon: Awaited<ReturnType<typeof fakeDaemon>>;

  afterEach(async () => {
    await daemon?.close();
  });

  it("says which specialist is talking, so the message can be held for review", async () => {
    // Without this the daemon cannot tell an agent's `bench tell` from the
    // developer typing in the cockpit, and holds both.
    daemon = await fakeDaemon();
    await runBench(
      { BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent" },
      ["tell", "child", "build the thing"],
    );

    expect(daemon.lastBody()).toMatchObject({ text: "build the thing", from: "sess-parent" });
  });

  it("mints a fresh id for each message, so a resent request is recognisable as a repeat (#160)", async () => {
    daemon = await fakeDaemon();
    await runBench(
      { BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent" },
      ["tell", "child", "build the thing"],
    );
    const first = daemon.lastBody().messageId;
    expect(typeof first).toBe("string");
    expect(first.length).toBeGreaterThan(0);

    await runBench(
      { BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent" },
      ["tell", "child", "build another thing"],
    );
    expect(daemon.lastBody().messageId).not.toBe(first);
  });
});

describe("bench close", () => {
  let daemon: Awaited<ReturnType<typeof fakeDaemon>>;

  afterEach(async () => {
    await daemon?.close();
  });

  it("closes a sub-agent it opened itself", async () => {
    daemon = await fakeDaemon();
    await runBench(
      { BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent" },
      ["close", "child"],
    );

    expect(daemon.closed()).toEqual(["sess-child"]);
  });

  it("refuses a tab it did not open, even on the same project", async () => {
    daemon = await fakeDaemon();
    await expect(
      runBench({ BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent" }, ["close", "other"]),
    ).rejects.toThrow(/not a tab you opened/);

    expect(daemon.closed()).toEqual([]);
  });

  it("refuses to close itself", async () => {
    daemon = await fakeDaemon();
    await expect(
      runBench({ BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent" }, ["close", "parent"]),
    ).rejects.toThrow(/that is you/);

    expect(daemon.closed()).toEqual([]);
  });

  it("reports uncommitted work instead of forcing it away", async () => {
    daemon = await fakeDaemon({
      closeStatus: 409,
      closeBody: { error: "the worktree has work that exists nowhere else", changes: 3, unmergedCommits: 1 },
    });

    await expect(
      runBench({ BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent" }, ["close", "child"]),
    ).rejects.toThrow(/3 uncommitted files and 1 commit on no other branch/);

    // Asked once, plainly - never retried with force from the CLI itself.
    expect(daemon.closed()).toEqual(["sess-child"]);
  });
});

describe("bench remote off", () => {
  let daemon: Awaited<ReturnType<typeof fakeDaemon>>;
  afterEach(async () => { await daemon?.close(); });

  it("asks the daemon to turn remote off", async () => {
    daemon = await fakeDaemon();
    const { stderr } = await runBench({ BENCH_URL: daemon.url, BENCH_TOKEN: "tok" }, ["remote", "off"]);

    expect(daemon.remoteOffCalls()).toBe(1);
    expect(stderr).toContain("remote is off");
  });
});

describe("the sub-agent workflow, from the agent's side", () => {
  let daemon: Awaited<ReturnType<typeof fakeDaemon>>;
  const env = () => ({ BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent", BENCH_SELF_MODEL: "opus" });
  afterEach(async () => { await daemon?.close(); });

  it("opens a tab on the model it is asked for", async () => {
    daemon = await fakeDaemon();
    await runBench(env(), ["new", "themes", "--model", "fable", "--as", "specialist"]);
    expect(daemon.lastBody()).toMatchObject({ label: "themes", model: "fable", role: "specialist" });
  });

  it("says plainly when a message is held for the developer, and that the answer will come to it", async () => {
    daemon = await fakeDaemon({ messageBody: { ok: true, held: true } });
    const { stderr } = await runBench(env(), ["tell", "child", "build it"]);
    expect(stderr).toMatch(/held/i);
    expect(stderr).toMatch(/dispatch/i);
    expect(stderr).toMatch(/end your turn/i);
  });

  it("says the tab is working and the answer comes back on its own", async () => {
    daemon = await fakeDaemon({ messageBody: { ok: true } });
    const { stderr } = await runBench(env(), ["tell", "child", "build it"]);
    expect(stderr).toMatch(/comes back to you/i);
    expect(stderr).toMatch(/end your turn/i);
  });

  it("marks the tabs this specialist opened in bench ls", async () => {
    daemon = await fakeDaemon();
    const { stdout } = await runBench(env(), ["ls"]);
    const line = (label: string) => stdout.split("\n").find((l) => l.startsWith(label))!;
    expect(line("child")).toMatch(/opened by you/);
    expect(line("other")).not.toMatch(/opened by you/);
  });

  it("reads back the last thing a tab said", async () => {
    daemon = await fakeDaemon({ thread: [
      { seq: 1, at: "t", kind: "user", body: "build it" },
      { seq: 2, at: "t", kind: "reply", body: "first answer" },
      { seq: 3, at: "t", kind: "reply", body: "the full final answer" },
      { seq: 4, at: "t", kind: "report", body: "Built it", reportSeq: 2 },
    ] });
    const { stdout } = await runBench(env(), ["read", "child"]);
    expect(stdout).toContain("the full final answer");
    expect(stdout).not.toContain("first answer");
    expect(stdout).toContain("Built it");
  });
});

describe("bench publish", () => {
  let daemon: Awaited<ReturnType<typeof fakeDaemon>>;
  afterEach(async () => { await daemon?.close(); });

  it("sends the file's absolute path and prints only the link on stdout", async () => {
    daemon = await fakeDaemon();
    const { stdout, stderr } = await runBench(
      { BENCH_URL: daemon.url, BENCH_TOKEN: "tok", BENCH_SESSION_ID: "sess-parent" },
      ["publish", "some/report.html"],
    );
    expect(daemon.lastBody().path).toBe(join(process.cwd(), "some/report.html"));
    expect(stdout).toBe("https://example.test/link\n");
    expect(stderr).toMatch(/Anyone with that link can open it/);
  });
});

describe("specialists on another machine (#231)", () => {
  let daemon: Awaited<ReturnType<typeof fakeDaemon>>;
  afterEach(async () => { await daemon?.close(); });
  const env = () => ({ BENCH_URL: daemon.url, BENCH_TOKEN: "t", BENCH_SESSION_ID: "sess-parent" });

  it("messages one by label@machine, and says no answer comes back", async () => {
    daemon = await fakeDaemon();
    const { stderr } = await runBench(env(), ["tell", "web@tower", "is", "it", "final?"]);
    expect(daemon.lastBody()).toMatchObject({ to: "web", machine: "tower", text: "is it final?", from: "sess-parent" });
    expect(stderr).toContain('told "web" on Tower');
    expect(stderr).toContain("does not come back by itself");
  });

  it("lists them only when asked", async () => {
    daemon = await fakeDaemon();
    expect((await runBench(env(), ["ls"])).stdout).not.toContain("Tower");
    const { stdout } = await runBench(env(), ["ls", "--all"]);
    expect(stdout).toContain("On Tower\nweb@tower\topus\tworking");
    expect(stdout).toContain("On Old: asleep");
  });
});
