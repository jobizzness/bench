import { describe, it, expect, afterEach, beforeAll, afterAll } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { PowerHub, loadPowerConfig, runCommand } from "../src/daemon/power.js";
import { createServer } from "../src/daemon/server.js";
import { parseState } from "../src/shared/power.js";

const entry = (over: Record<string, string> = {}) => ({
  label: "Cloud workstation", start: "echo booting", stop: "echo stopped", status: "echo running", ...over,
});

let dirs: string[] = [];
const home = async (config?: unknown, raw?: string) => {
  const dir = await mkdtemp(join(tmpdir(), "bench-power-"));
  dirs.push(dir);
  if (config !== undefined) await writeFile(join(dir, "power.json"), JSON.stringify(config));
  if (raw !== undefined) await writeFile(join(dir, "power.json"), raw);
  return dir;
};
afterEach(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); dirs = []; });

describe("power.json", () => {
  it("reads a valid file", async () => {
    const dir = await home({ machines: { workstation: entry({ stopForce: "echo forced", matchHostname: "ws" }) } });
    const got = loadPowerConfig(dir, () => {});
    expect(Object.keys(got)).toEqual(["workstation"]);
    expect(got.workstation.stopForce).toBe("echo forced");
  });

  it("is off without a file", async () => {
    expect(loadPowerConfig(await home(), () => { throw new Error("said something"); })).toEqual({});
  });

  it("is off with one line when the file is invalid, and does not throw", async () => {
    for (const bad of [{ machines: { w: { label: "x" } } }, { machines: { "a b": entry() } }, { nope: 1 }]) {
      const said: string[] = [];
      expect(loadPowerConfig(await home(bad), (l) => said.push(l))).toEqual({});
      expect(said).toHaveLength(1);
    }
    const said: string[] = [];
    expect(loadPowerConfig(await home(undefined, "{not json"), (l) => said.push(l))).toEqual({});
    expect(said).toHaveLength(1);
  });
});

describe("reading a state", () => {
  it("takes the first line naming one, case-insensitively", () => {
    expect(parseState(["checking", "VM: RUNNING", "bench: stopped"])).toEqual({ state: "running", line: "VM: RUNNING" });
    expect(parseState(["status: TERMINATED"]).state).toBe("off");
    expect(parseState(["vm is stopped"]).state).toBe("off");
    expect(parseState(["it is off"]).state).toBe("off");
    expect(parseState(["starting up"]).state).toBe("starting");
    expect(parseState(["stopping"]).state).toBe("stopping");
  });

  it("is unknown for anything else, keeping the line", () => {
    expect(parseState(["", "gcloud: not signed in"])).toEqual({ state: "unknown", line: "gcloud: not signed in" });
    expect(parseState([])).toEqual({ state: "unknown", line: "" });
  });
});

function hub(entries: Record<string, ReturnType<typeof entry>>, extra: Record<string, unknown> = {}) {
  const said: string[] = [];
  return { power: new PowerHub({ entries, log: (l) => said.push(l), ...extra }), said };
}

describe("PowerHub", () => {
  it("checks every target once when asked at startup (#227)", async () => {
    const said: string[] = [];
    const hub = new PowerHub({ entries: { a: entry({ status: "echo running" }), b: entry({ status: "echo stopped" }) }, log: (l) => said.push(l) });
    hub.checkAll();
    await Promise.all([hub.idle("a"), hub.idle("b")]);
    expect(hub.list().map((t) => [t.name, t.state])).toEqual([["a", "running"], ["b", "off"]]);
    expect(said.filter((l) => l.includes("startup")).length).toBe(2);
  });

  it("checks nothing at startup with nothing configured", () => {
    const hub = new PowerHub({ entries: {} });
    expect(() => hub.checkAll()).not.toThrow();
    expect(hub.list()).toEqual([]);
  });

  it("runs only the configured command, then reads the state from status", async () => {
    const { power, said } = hub({ workstation: entry({ status: "echo vm is stopped" }) });
    const outcome = power.request("workstation", "start", "local");
    expect(outcome.status).toBe(202);
    expect(power.list()[0].running?.action).toBe("start");
    expect(power.list()[0].state).toBe("starting");
    await power.idle("workstation");
    const [view] = power.list();
    expect(view.output).toEqual(["booting"]);
    expect(view.state).toBe("off");
    expect(view.checkedAt).not.toBeNull();
    expect(view.running).toBeNull();
    expect(said.join("\n")).toMatch(/power local workstation start exit=0 \d+ms/);
  });

  it("refuses an unknown target or action, and logs it", async () => {
    const { power, said } = hub({ workstation: entry() });
    expect(power.request("nope", "start", "remote").status).toBe(404);
    expect(power.request("workstation", "rm -rf /", "remote").status).toBe(404);
    expect(power.request("workstation", "stopForce", "remote").status).toBe(404);
    expect(power.request("__proto__", "start", "remote").status).toBe(404);
    expect(said).toHaveLength(4);
    expect(said[0]).toMatch(/remote nope start refused/);
  });

  it("rejects a second action while one runs, without queueing it", async () => {
    const { power } = hub({ workstation: entry({ start: "sleep 0.3 && echo up" }) });
    expect(power.request("workstation", "start", "local").status).toBe(202);
    const second = power.request("workstation", "status", "local");
    expect(second.status).toBe(409);
    await power.idle("workstation");
    expect(power.list()[0].output).toEqual(["up"]);
  });

  it("keeps a refused shutdown's message, and runs stopForce only when configured", async () => {
    const { power } = hub({ workstation: entry({
      stop: "echo specialists still working; exit 2", stopForce: "echo forced", status: "echo running",
    }) });
    power.request("workstation", "stop", "local");
    await power.idle("workstation");
    const [refused] = power.list();
    expect(refused.last?.code).toBe(2);
    expect(refused.output).toEqual(["specialists still working"]);
    expect(refused.canForce).toBe(true);
    expect(refused.state).toBe("running");
    expect(power.request("workstation", "stopForce", "local").status).toBe(202);
    await power.idle("workstation");
    expect(power.list()[0].output).toEqual(["forced"]);
  });

  it("keeps the last 200 lines", async () => {
    const { power } = hub({ workstation: entry({ start: "seq 1 250" }) });
    power.request("workstation", "start", "local");
    await power.idle("workstation");
    const { output } = power.list()[0];
    expect(output).toHaveLength(200);
    expect(output[0]).toBe("51");
    expect(output.at(-1)).toBe("250");
  });

  it("tells the cockpit about every change", async () => {
    const { power } = hub({ workstation: entry() });
    let changes = 0;
    power.onChange(() => { changes += 1; });
    power.request("workstation", "status", "local");
    await power.idle("workstation");
    expect(changes).toBeGreaterThanOrEqual(2);
  });
});

describe("timeouts", () => {
  it("kills the whole process tree", async () => {
    const dir = await home();
    const marker = join(dir, "grandchild-survived");
    // The shell backgrounds a grandchild that would write the marker; killing
    // only the shell would leave it to.
    const command = `sh -c 'sleep 1.5; touch ${marker}' & wait`;
    const out = await runCommand(command, 300, () => {});
    expect(out.timedOut).toBe(true);
    await new Promise((r) => setTimeout(r, 1800));
    expect(existsSync(marker)).toBe(false);
  });

  it("says so in the output and reads the state after", async () => {
    const { power } = hub({ workstation: entry({ start: "sleep 5" }) }, { timeoutMs: 200 });
    power.request("workstation", "start", "local");
    await power.idle("workstation");
    expect(power.list()[0].output.at(-1)).toMatch(/Stopped after/);
  });
});

describe("routes", () => {
  let server: ReturnType<typeof createServer>;
  let base: string;
  let power: PowerHub;
  const headers = { "x-bench-token": "t", "content-type": "application/json" };
  beforeAll(async () => {
    power = new PowerHub({ entries: { workstation: entry({ start: "sleep 0.5" }) }, log: () => {} });
    server = createServer({
      config: { home: "/tmp/bench-power-route", port: 0, token: "t", pluginDir: "/tmp/plugin", hookCommand: "x", projectsRoot: "/tmp" } as any,
      registry: { list: () => [] } as any,
      power,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server.close(); });

  it("lists targets, and never executes anything from a body", async () => {
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    expect(((await (await fetch(`${base}/api/power`, { headers })).json()) as any).targets[0].name).toBe("workstation");
    expect((await post("/api/power/workstation/start", { command: "touch /tmp/pwned-by-body" })).status).toBe(202);
    expect((await post("/api/power/workstation/status", {})).status).toBe(409);
    await power.idle("workstation");
    expect(existsSync("/tmp/pwned-by-body")).toBe(false);
    expect((await post("/api/power/other/start", {})).status).toBe(404);
    expect((await post("/api/power/workstation/format", {})).status).toBe(404);
  });

  it("answers an empty list when none are configured", async () => {
    const bare = createServer({
      config: { home: "/tmp/bench-power-route", port: 0, token: "t", pluginDir: "/tmp/plugin", hookCommand: "x", projectsRoot: "/tmp" } as any,
      registry: { list: () => [] } as any,
    });
    await new Promise<void>((resolve) => bare.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(bare.address() as AddressInfo).port}`;
    expect(await (await fetch(`${url}/api/power`, { headers })).json()).toEqual({ targets: [] });
    expect((await fetch(`${url}/api/power/x/start`, { method: "POST", headers })).status).toBe(404);
    bare.close();
  });
});
