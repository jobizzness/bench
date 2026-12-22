import { describe, it, expect, vi } from "vitest";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionRegistry } from "../src/daemon/registry.js";
import { SessionStore } from "../src/daemon/store.js";
import { DEFAULT_MODEL } from "../src/shared/models.js";
import { waitFor } from "./helpers/wait-for.js";

async function setup() {
  const home = await mkdtemp(join(tmpdir(), "bench-home-"));
  const project = await mkdtemp(join(tmpdir(), "bench-proj-"));
  const worktree = join(project, ".claude", "worktrees", "auth");
  await mkdir(worktree, { recursive: true });

  const id = "sess-remodel";
  const reportsDir = join(project, ".bench", "reports", id);
  await mkdir(reportsDir, { recursive: true });

  const config = {
    home, port: 7420, token: "t",
    pluginDir: "/nonexistent/plugin",
    hookCommand: "node /nonexistent/hook.js",
    projectsRoot: project,
  };

  const store = new SessionStore(home);
  await store.put({
    id, label: "auth", project, worktree, branch: "bench/auth-abcd1234", reportsDir,
    model: "opus", port: 3101, createdAt: "2026-08-22T00:00:00.000Z",
  });

  const registry = new SessionRegistry(config as any);
  await registry.restore();
  return { registry, store, id, home };
}

describe("moving a specialist to another model", () => {
  it("records the new model on the row", async () => {
    const { registry, id } = await setup();
    await registry.setModel(id, "haiku");
    expect(registry.list().find((r) => r.id === id)!.model).toBe("haiku");
  });

  it("writes it down, so a restart does not put it back", async () => {
    // The model is what a revived specialist is spawned with. A change held
    // only in memory would quietly move it back on the next daemon.
    const { registry, store, id } = await setup();
    await registry.setModel(id, "fable");

    // The write is not awaited by setModel - it is a store write nobody is
    // blocking on - so give it the tick it needs.
    await new Promise((r) => setTimeout(r, 50));
    expect((await store.all()).find((r) => r.id === id)!.model).toBe("fable");
  });

  it("refuses a model this bench does not offer", async () => {
    const { registry, id } = await setup();
    await expect(registry.setModel(id, "gpt-2")).rejects.toThrow(/not a model this bench offers/);
    expect(registry.list().find((r) => r.id === id)!.model).toBe("opus");
  });

  it("refuses one whose provider has no key, and changes nothing", async () => {
    // The refusal has to land here, while the developer is looking at the
    // modal - not on the next prompt, two minutes later.
    const { registry, id } = await setup();
    await expect(registry.setModel(id, "google/gemini-3.7-flash"))
      .rejects.toThrow(/no OpenRouter key/);
    expect(registry.list().find((r) => r.id === id)!.model).toBe("opus");
  });

  it("refuses devin and devin:<family> - Devin was removed (#218)", async () => {
    const { registry, id } = await setup();
    for (const model of ["devin", "devin:adaptive", "devin:opus"]) {
      await expect(registry.setModel(id, model)).rejects.toThrow(/not a model this bench offers/);
    }
    expect(registry.list().find((r) => r.id === id)!.model).toBe("opus");
  });

  it("says nothing and does nothing when it is already on that model", async () => {
    const { registry, id } = await setup();
    await registry.setModel(id, "opus");
    expect(registry.list().find((r) => r.id === id)!.model).toBe("opus");
  });

  it("has never heard of a specialist that is not there", async () => {
    const { registry } = await setup();
    await expect(registry.setModel("nobody", "haiku")).rejects.toThrow(/no such specialist/);
  });
});

describe("moving a specialist across a runtime boundary (#113)", () => {
  it("keeps resumable when the model change stays within a runtime", async () => {
    // opus -> sonnet is still Claude on both sides, so the transcript the CLI
    // holds is still one the new process can resume - this is the behaviour
    // setModel's doc comment promises and #113 must not regress it.
    const { registry, store, id } = await setup();
    await store.markResumable(id);
    const entry = (registry as any).entries.get(id);
    entry.resumable = true;

    await registry.setModel(id, "sonnet");

    expect(entry.resumable).toBe(true);
    await waitFor(
      async () => ((await store.all()).find((r) => r.id === id)?.model === "sonnet" ? true : null),
      "model written to disk",
    );
    expect((await store.all()).find((r) => r.id === id)!.resumable).toBe(true);
  });

  it("clears resumable going from a Claude model to Antigravity", async () => {
    const { registry, store, id } = await setup();
    const entry = (registry as any).entries.get(id);
    entry.resumable = true;

    await registry.setModel(id, "agy");

    expect(entry.resumable).toBe(false);
    await waitFor(
      async () => ((await store.all()).find((r) => r.id === id)?.resumable === false ? true : null),
      "resumable cleared on disk",
    );
    expect((await store.all()).find((r) => r.id === id)!.resumable).toBe(false);
  });

  it("clears resumable going from Antigravity to a Claude model", async () => {
    const { registry, store, id } = await setup();
    await registry.setModel(id, "agy");
    const entry = (registry as any).entries.get(id);
    entry.resumable = true;
    entry.runtimeSessionId = "agy-conversation-1";

    await registry.setModel(id, "sonnet");

    expect(entry.resumable).toBe(false);
    expect(entry.runtimeSessionId).toBeUndefined();
    await waitFor(
      async () => ((await store.all()).find((r) => r.id === id)?.resumable === false ? true : null),
      "resumable cleared on disk",
    );
    const onDisk = (await store.all()).find((r) => r.id === id)!;
    expect(onDisk.resumable).toBe(false);
    expect(onDisk.runtimeSessionId).toBeUndefined();
  });

  it("keeps resumable moving between Antigravity models — both are antigravity", async () => {
    const { registry, store, id } = await setup();
    await registry.setModel(id, "agy");
    await waitFor(
      async () => ((await store.all()).find((r) => r.id === id)?.model === "agy" ? true : null),
      "first model change written to disk",
    );
    await store.markResumable(id);
    const entry = (registry as any).entries.get(id);
    entry.resumable = true;
    entry.runtimeSessionId = "agy-conversation-1";

    await registry.setModel(id, "agy:gemini-3.8-flash-high");

    expect(entry.resumable).toBe(true);
    expect(entry.runtimeSessionId).toBe("agy-conversation-1");
    await waitFor(
      async () => ((await store.all()).find((r) => r.id === id)?.model === "agy:gemini-3.8-flash-high" ? true : null),
      "model written to disk",
    );
    expect((await store.all()).find((r) => r.id === id)!.resumable).toBe(true);
  });
});

describe("a specialist stored on Devin, after Devin was removed (#218)", () => {
  async function restoreOn(model: string) {
    const home = await mkdtemp(join(tmpdir(), "bench-home-"));
    const project = await mkdtemp(join(tmpdir(), "bench-proj-"));
    const worktree = join(project, ".claude", "worktrees", "old");
    await mkdir(worktree, { recursive: true });
    const id = "sess-retired";
    const reportsDir = join(project, ".bench", "reports", id);
    await mkdir(reportsDir, { recursive: true });

    const store = new SessionStore(home);
    await store.put({
      id, label: "old", project, worktree, branch: "bench/old-abcd1234", reportsDir,
      model, port: 3102, createdAt: "2026-08-22T00:00:00.000Z",
      resumable: true, runtimeSessionId: "devin-conversation-1",
    });

    const config = {
      home, port: 7420, token: "t",
      pluginDir: "/nonexistent/plugin",
      hookCommand: "node /nonexistent/hook.js",
      projectsRoot: project,
    };
    const log = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const registry = new SessionRegistry(config as any);
      await registry.restore();
      const lines = log.mock.calls.map((call) => String(call[0])).filter((line) => line.includes(id));
      return { registry, store, id, lines };
    } finally {
      log.mockRestore();
    }
  }

  for (const model of ["devin", "devin:adaptive"]) {
    it(`still loads one on ${model}, moved to the default model with no conversation to resume`, async () => {
      const { registry, store, id, lines } = await restoreOn(model);

      expect(registry.list().find((r) => r.id === id)!.model).toBe(DEFAULT_MODEL);
      const entry = (registry as any).entries.get(id);
      expect(entry.resumable).toBe(false);
      expect(entry.runtimeSessionId).toBeUndefined();

      const onDisk = (await store.all()).find((r) => r.id === id)!;
      expect(onDisk.model).toBe(DEFAULT_MODEL);
      expect(onDisk.resumable).toBe(false);
      expect(onDisk.runtimeSessionId).toBeUndefined();

      // One line to the daemon's log, naming what moved and where to.
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(model);
      expect(lines[0]).toContain(DEFAULT_MODEL);
    });
  }

  it("leaves a specialist on any other model alone", async () => {
    const { registry, store, id, lines } = await restoreOn("agy");
    expect(registry.list().find((r) => r.id === id)!.model).toBe("agy");
    const onDisk = (await store.all()).find((r) => r.id === id)!;
    expect(onDisk.resumable).toBe(true);
    expect(onDisk.runtimeSessionId).toBe("devin-conversation-1");
    expect(lines).toHaveLength(0);
  });
});
