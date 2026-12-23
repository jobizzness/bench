import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  POWER_OUTPUT_LINES, parseState, type PowerAction, type PowerState, type PowerTargetView,
} from "../shared/power.js";

const entry = z.object({
  label: z.string().min(1),
  start: z.string().min(1),
  stop: z.string().min(1),
  status: z.string().min(1),
  stopForce: z.string().min(1).optional(),
  matchHostname: z.string().min(1).optional(),
});

const file = z.object({
  machines: z.record(z.string().regex(/^[A-Za-z0-9_-]+$/), entry),
});

export type PowerEntry = z.infer<typeof entry>;

export const DEFAULT_POWER_TIMEOUT_MS = 15 * 60_000;
const LINE_MAX = 500;

/**
 * `~/.bench/power.json`. Missing means no power controls; unreadable or
 * invalid means the same, with one line saying why - a typo here must not
 * stop the daemon, which is what every specialist hangs off.
 */
export function loadPowerConfig(home: string, log: (line: string) => void = defaultLog): Record<string, PowerEntry> {
  const path = join(home, "power.json");
  if (!existsSync(path)) return {};
  try {
    return file.parse(JSON.parse(readFileSync(path, "utf8"))).machines;
  } catch (error) {
    const why = error instanceof z.ZodError
      ? error.issues.map((issue) => `${issue.path.join(".") || "file"}: ${issue.message}`).join("; ")
      : error instanceof Error ? error.message : String(error);
    log(`bench: power controls off, ${path} is not valid: ${why}`);
    return {};
  }
}

function defaultLog(line: string): void {
  process.stderr.write(`${line}\n`);
}

export type PowerOutcome =
  | { status: 202; targets: PowerTargetView[] }
  | { status: 404 | 409; error: string };

interface Live {
  view: PowerTargetView;
  /** Resolves when the action in progress has finished and its status check
   * has run. */
  done: Promise<void> | null;
}

export interface PowerHubOptions {
  entries: Record<string, PowerEntry>;
  timeoutMs?: number;
  log?: (line: string) => void;
  now?: () => number;
}

/**
 * Runs the configured commands and nothing else. A request names a target and
 * an action; the command text only ever comes from `entries`.
 */
export class PowerHub {
  private readonly live = new Map<string, Live>();
  private readonly listeners = new Set<() => void>();
  private readonly timeoutMs: number;
  private readonly log: (line: string) => void;
  private readonly now: () => number;

  constructor(private readonly opts: PowerHubOptions) {
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_POWER_TIMEOUT_MS;
    this.log = opts.log ?? defaultLog;
    this.now = opts.now ?? Date.now;
    for (const [name, e] of Object.entries(opts.entries)) {
      this.live.set(name, {
        done: null,
        view: {
          name, label: e.label, matchHostname: e.matchHostname ?? null, state: "unknown", line: "",
          checkedAt: null, canForce: e.stopForce !== undefined, running: null, last: null, output: [],
        },
      });
    }
  }

  get enabled(): boolean {
    return this.live.size > 0;
  }

  list(): PowerTargetView[] {
    return [...this.live.values()].map(({ view }) => ({ ...view, output: [...view.output] }));
  }

  /** Called whenever a target changes, for publishing it. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Resolves once the target has nothing running. For tests and shutdown. */
  async idle(name: string): Promise<void> {
    await this.live.get(name)?.done;
  }

  /** Run `status` once for every target - at daemon start, so a card opens
   * on a real state rather than Unknown (#227). */
  checkAll(source = "startup"): void {
    for (const name of this.live.keys()) this.request(name, "status", source);
  }

  request(name: string, action: string, source: string): PowerOutcome {
    const target = this.live.get(name);
    const e = this.opts.entries[name];
    if (!target || !e || !Object.hasOwn(this.opts.entries, name)) {
      this.log(`bench: power ${source} ${name} ${action} refused: unknown target`);
      return { status: 404, error: "no such power target" };
    }
    const command = commandFor(e, action);
    if (command === null) {
      this.log(`bench: power ${source} ${name} ${action} refused: unknown action`);
      return { status: 404, error: "no such power action" };
    }
    if (target.view.running) {
      this.log(`bench: power ${source} ${name} ${action} refused: ${target.view.running.action} is running`);
      return { status: 409, error: `${target.view.running.action} is already running` };
    }
    target.done = this.run(target, action as PowerAction, command, source);
    return { status: 202, targets: this.list() };
  }

  private async run(target: Live, action: PowerAction, command: string, source: string): Promise<void> {
    const { view } = target;
    const began = this.now();
    view.running = { action, since: began };
    view.output = [];
    if (action === "start") view.state = "starting";
    if (action === "stop" || action === "stopForce") view.state = "stopping";
    this.changed();

    const outcome = await this.exec(command, (line) => {
      view.output.push(line);
      if (view.output.length > POWER_OUTPUT_LINES) view.output.splice(0, view.output.length - POWER_OUTPUT_LINES);
      this.changed();
    });
    this.log(`bench: power ${source} ${view.name} ${action} exit=${outcome.code ?? outcome.signal ?? "?"}`
      + `${outcome.timedOut ? " timed-out" : ""} ${this.now() - began}ms`);
    view.last = { action, code: outcome.code, at: this.now() };
    if (outcome.timedOut) view.output.push(`Stopped after ${Math.round(this.timeoutMs / 60_000)} minutes.`);

    if (action === "status") {
      this.readState(view, view.output, outcome.code);
    } else {
      // The state a start or stop left behind is whatever status says now.
      const check = await this.exec(this.opts.entries[view.name].status, () => {});
      this.readState(view, check.lines, check.code);
    }
    view.running = null;
    this.changed();
  }

  private readState(view: PowerTargetView, lines: readonly string[], code: number | null): void {
    const read = parseState(lines);
    const state: PowerState = code === null ? "unknown" : read.state;
    view.state = state;
    view.line = read.line;
    view.checkedAt = this.now();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  private exec(command: string, onLine: (line: string) => void): Promise<ExecOutcome> {
    return runCommand(command, this.timeoutMs, onLine);
  }
}

function commandFor(e: PowerEntry, action: string): string | null {
  switch (action) {
    case "start": return e.start;
    case "stop": return e.stop;
    case "status": return e.status;
    case "stopForce": return e.stopForce ?? null;
    default: return null;
  }
}

export interface ExecOutcome {
  code: number | null;
  signal: string | null;
  timedOut: boolean;
  lines: string[];
}

/**
 * Runs one configured command through the shell, streaming its lines, and on
 * timeout kills it and everything it started - `workspace --shutdown` is a
 * script that starts other programs, and killing only the script leaves them.
 */
export function runCommand(command: string, timeoutMs: number, onLine: (line: string) => void): Promise<ExecOutcome> {
  return new Promise((resolve) => {
    const windows = process.platform === "win32";
    const child = spawn(command, { shell: true, detached: !windows, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const lines: string[] = [];
    let timedOut = false;
    let settled = false;
    const tails = new Map<string, string>();

    const take = (which: string) => (chunk: Buffer) => {
      const parts = ((tails.get(which) ?? "") + chunk.toString("utf8")).split(/\r?\n/);
      tails.set(which, parts.pop() ?? "");
      for (const part of parts) emit(part);
    };
    const emit = (text: string) => {
      const line = text.length > LINE_MAX ? `${text.slice(0, LINE_MAX)}…` : text;
      lines.push(line);
      onLine(line);
    };
    child.stdout.on("data", take("out"));
    child.stderr.on("data", take("err"));

    const finish = (code: number | null, signal: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const tail of tails.values()) if (tail !== "") emit(tail);
      resolve({ code, signal, timedOut, lines });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);
    timer.unref?.();
    child.on("error", (error) => { emit(error.message); finish(null, null); });
    child.on("close", (code, signal) => finish(code, signal));
  });
}

function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
    else process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}
