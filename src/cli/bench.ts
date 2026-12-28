#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { askForRestart, runRestart, WORKER_COMMAND } from "./restart.js";
import { isRole, ROLES } from "../shared/roles.js";
import { slugify } from "../shared/slug.js";
import { inheritedModel } from "../shared/auto-routers.js";
import { quoted } from "../shared/sender.js";
import type { PeerMachine } from "../shared/peers.js";

/**
 * The bench, from inside it.
 *
 * A specialist that has been asked to spec something and hand it to an
 * implementer needs a way to open a tab. It has a shell, so it could always
 * have curled the daemon - but it would have had to invent the URL, and
 * inventing an API is exactly what an agent should not be doing.
 *
 * A command rather than a documented request, for one reason above the
 * others: the token never reaches a command line. `curl "...?token=$(cat
 * ~/.bench/token)"` puts the secret in `ps` output for every process on the
 * machine to read. This reads it itself.
 *
 *   bench ls [--all]
 *   bench new <label> [--as <role>] [--model <id>]
 *   bench tell <label|id>[@machine] <text...>
 *   bench read <label|id>
 *   bench publish <file>
 *   bench close <label|id>
 *   bench restart [--build]
 *
 * There is no --project. A specialist works on one codebase and staffs it
 * with specialists on the same one; a tab somewhere else is the developer's
 * call, made in the cockpit. The same project on another of the developer's
 * machines is still the same project: `ls --all` lists the specialists there
 * and `tell <label>@<machine>` messages one (#231).
 */

const HOME = process.env.BENCH_HOME ?? join(homedir(), ".bench");
const PORT = process.env.BENCH_COCKPIT_PORT ?? "7420";
const BASE = process.env.BENCH_URL ?? `http://127.0.0.1:${PORT}`;

function token(): string {
  const fromEnv = process.env.BENCH_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  try {
    return readFileSync(join(HOME, "token"), "utf8").trim();
  } catch {
    fail(`no cockpit token. Looked in ${join(HOME, "token")} and $BENCH_TOKEN.`);
  }
}

function fail(message: string): never {
  process.stderr.write(`bench: ${message}\n`);
  process.exit(1);
}

async function call(path: string, init?: RequestInit): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { "x-bench-token": token(), "content-type": "application/json", ...(init?.headers ?? {}) },
    });
  } catch {
    fail(`no daemon answering at ${BASE}. Is Bench running?`);
  }

  if (res.status === 401) fail("the cockpit refused this token.");
  const body = await res.json().catch(() => ({}));
  if (!res.ok) fail(body.error ?? `${path} returned ${res.status}`);
  return body;
}

interface Row {
  id: string;
  label: string;
  project: string;
  status: string;
  detail: string;
  /** What this tab was opened on - already public on the roster the cockpit
   * reads, so a specialist asking "what model is X on" is a display gap, not
   * a new thing to expose. */
  model: string;
  /** The specialist whose `bench new` opened this tab, or null for one the
   * developer opened from the cockpit. What `close` checks against - a
   * specialist may only close a tab it opened itself. */
  createdBy: string | null;
}

const rows = async (): Promise<Row[]> => (await call("/api/roster")).rows ?? [];

/** The project this specialist is working on, which is the only one it staffs. */
function ownProject(all: Row[]): string {
  const id = process.env.BENCH_SESSION_ID;
  const mine = id ? all.find((r) => r.id === id) : undefined;
  if (mine) return mine.project;
  return process.env.BENCH_PROJECT
    ?? fail("cannot tell which project this is. Run this from inside a specialist.");
}

/** Labels repeat across projects, so a name only resolves within one. */
function find(all: Row[], project: string, name: string): Row | undefined {
  const here = all.filter((r) => r.project === project);
  // Labels are what a person writes now, so matching one from a command line
  // cannot be exact: `bench tell cash-pickup` should find "Cash pickup".
  return here.find((r) => r.id === name)
    ?? here.find((r) => r.label === name)
    ?? here.find((r) => slugify(r.label) === slugify(name));
}

function resolve(all: Row[], project: string, name: string): Row {
  const found = find(all, project, name);
  if (found) return found;

  const here = all.filter((r) => r.project === project);
  const known = here.map((r) => r.label).join(", ") || "nobody";
  return fail(`no specialist called "${name}" on this project. Here: ${known}.`);
}

/** `label@machine`, split at the last `@` - or null when there is none. */
function awayAddress(name: string): { to: string; machine: string } | null {
  const at = name.lastIndexOf("@");
  return at > 0 && at < name.length - 1 ? { to: name.slice(0, at), machine: name.slice(at + 1) } : null;
}

/** Specialists on this project on the developer's other machines. */
async function listAway(): Promise<void> {
  const me = process.env.BENCH_SESSION_ID ?? "";
  const { machines } = await call(`/api/peers/roster?from=${encodeURIComponent(me)}`) as { machines: PeerMachine[] };
  if (machines.length === 0) process.stdout.write("\nNo other machine is signed in to this account.\n");
  for (const machine of machines) {
    const why = machine.note ?? (machine.tabs.length === 0 ? "nothing shared on this project" : "");
    process.stdout.write(`\nOn ${machine.name}${why ? `: ${why}` : ""}\n`);
    for (const tab of machine.tabs) process.stdout.write(`${tab.address}\t${tab.model}\t${tab.status}\n`);
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  if (command === "ls") {
    const all = await rows();
    const project = ownProject(all);
    const me = process.env.BENCH_SESSION_ID;
    for (const row of all.filter((r) => r.project === project)) {
      const self = row.id === me ? " (you)" : "";
      // The tabs this specialist is responsible for - the ones whose answers
      // come back to it, and the only ones it may close.
      const mine = me && row.createdBy === me ? " (opened by you)" : "";
      process.stdout.write(`${row.label}${self}${mine}\t${row.model}\t${row.status}\t${row.detail}\n`);
    }
    if (args.includes("--all")) await listAway();
    return;
  }

  if (command === "new") {
    // `bench new implementer --as implementer` is the common shape, but the
    // label names the work as often as the kind, so they are separate.
    const as = args.indexOf("--as");
    const role = as === -1 ? undefined : args[as + 1];
    // The developer asking for "a Fable tab" is asking for a model, not a
    // role; without this an agent had to go round the CLI to the API.
    const m = args.indexOf("--model");
    const askedModel = m === -1 ? undefined : args[m + 1];
    if (m !== -1 && !askedModel) fail("--model needs a model id, e.g. --model fable");
    const flagged = new Set([as, as + 1, m, m + 1].filter((_, k) => (k < 2 ? as : m) !== -1));
    const label = args.filter((_, i) => !flagged.has(i))[0];
    if (!label) fail(`usage: bench new <label> [--as ${ROLES.join("|")}] [--model <id>]`);
    if (as !== -1 && !isRole(role)) fail(`bench: no such role "${role ?? ""}". One of: ${ROLES.join(", ")}`);

    const all = await rows();
    const project = ownProject(all);
    const { id, model } = await call("/api/sessions", {
      method: "POST",
      // No model unless this specialist is itself on an auto router: the
      // daemon otherwise fills it from the role, which is what knows that a
      // researcher should not be opened on Opus. Auto mode is not a model
      // choice, so it is the one thing that follows into the tab it opens.
      // Who is asking, so the daemon can hold the first message this
      // specialist sends it for the developer to read, rather than let it
      // run unseen. Always set: this command only ever runs inside a
      // specialist's own shell.
      body: JSON.stringify({
        label, project, role,
        model: askedModel ?? inheritedModel(process.env.BENCH_SELF_MODEL),
        createdBy: process.env.BENCH_SESSION_ID,
      }),
    });

    // It opens empty on purpose: what it is for is the first thing you tell
    // it, which is `bench tell`.
    process.stdout.write(`${id}\n`);
    process.stderr.write(
      `bench: opened "${label}" (${role ?? "specialist"} · ${model}). It is waiting - tell it what to do:\n`
      + `  bench tell ${label} "..."\n`,
    );
    return;
  }

  if (command === "tell") {
    const [name, ...rest] = args;
    const text = rest.join(" ").trim();
    if (!name || text === "") fail('usage: bench tell <label> "<what to do>"');

    const all = await rows();
    const project = ownProject(all);
    // A tab here whose own label has an "@" in it wins over the address.
    const away = find(all, project, name) ? null : awayAddress(name);
    if (away) {
      const sent = await call("/api/peers/tell", {
        method: "POST",
        body: JSON.stringify({ ...away, text, from: process.env.BENCH_SESSION_ID, messageId: randomUUID() }),
      });
      process.stderr.write(
        `bench: told ${quoted(sent.label)} on ${sent.machine}. Its answer does not come back by itself: `
        + "it has been told how to message you if it needs to. Do not poll or wait.\n",
      );
      return;
    }
    const target = resolve(all, project, name);
    if (target.id === process.env.BENCH_SESSION_ID) fail("that is you.");

    const told = await call(`/api/sessions/${target.id}/message`, {
      method: "POST",
      // Said by a specialist, not typed by the developer. A tab this one
      // opened holds its first message for the developer to read before it
      // runs, and this is how the daemon can tell the two apart.
      // `messageId` is minted here, once, so a retry of this exact call -
      // below this process rather than within it - lands as the same id
      // rather than a second turn (#160).
      body: JSON.stringify({ text, from: process.env.BENCH_SESSION_ID, messageId: randomUUID() }),
    });
    // What happens next, said where the agent will read it - the part agents
    // got wrong was not the sending but the waiting: polling, sleeping, or
    // asking the tab to `bench tell` them back.
    const mine = target.createdBy === process.env.BENCH_SESSION_ID;
    process.stderr.write(
      told?.held
        ? `bench: ${target.label} is held: your message waits for the developer to read and dispatch, and it has not started. `
          + `Say in your reply that it is waiting on them. Once it runs, its answer comes back to you as a message. End your turn now; do not poll.\n`
        : mine
          ? `bench: told ${target.label}. It is working; its answer comes back to you as a message when its turn ends. End your turn now; do not poll or sleep.\n`
          : `bench: told ${target.label}.\n`,
    );
    return;
  }

  /**
   * The last thing a tab said, and its latest report - for when the answer
   * that came back was cut short, or arrived before this conversation was
   * cleared. Reading, not waiting: the answer to a `tell` arrives on its own.
   */
  if (command === "read") {
    const [name] = args;
    if (!name) fail("usage: bench read <label>");
    const all = await rows();
    const target = resolve(all, ownProject(all), name);
    const { entries = [] } = await call(`/api/sessions/${target.id}/thread`) as { entries?: Array<{ kind: string; body: string; reportSeq?: number }> };
    const reply = [...entries].reverse().find((e) => e.kind === "reply");
    const report = [...entries].reverse().find((e) => e.kind === "report" && e.reportSeq !== undefined);
    process.stdout.write(`${target.label} - ${target.status}${target.detail ? ` (${target.detail})` : ""}\n\n`);
    process.stdout.write(reply ? `${reply.body}\n` : "(nothing said yet)\n");
    if (report) process.stdout.write(`\nLatest report: "${report.body}" (turn ${report.reportSeq})\n`);
    return;
  }

  /**
   * A link to a file anyone can open - "upload this report and send me the
   * link". Uploaded to the developer's own Storage, signed in as them; a
   * report or answer page goes up as the full styled page. The link works
   * until the file is deleted, 30 days on.
   */
  if (command === "publish") {
    const [file] = args;
    if (!file) fail("usage: bench publish <file>");
    const { url, name } = await call("/api/publish", {
      method: "POST",
      body: JSON.stringify({ path: resolvePath(file) }),
    }) as { url: string; name: string };
    process.stdout.write(`${url}\n`);
    process.stderr.write(
      `bench: published ${name}. Anyone with that link can open it - give it to the developer as it is. `
      + "It stops working when the file is deleted, 30 days from now.\n",
    );
    return;
  }

  if (command === "close") {
    const [name] = args;
    if (!name) fail("usage: bench close <label>");

    const all = await rows();
    const target = resolve(all, ownProject(all), name);
    if (target.id === process.env.BENCH_SESSION_ID) fail("that is you.");
    // The token every `bench` command carries is the one shared cockpit
    // token, not a per-specialist credential - the daemon has no way to
    // check this itself. So the rule that a specialist may only close a
    // sub-agent it opened lives here, same as `tell`'s "that is you" above.
    if (target.createdBy !== process.env.BENCH_SESSION_ID) {
      fail(`"${target.label}" is not a tab you opened. You can only close one you opened yourself with \`bench new\`.`);
    }

    // Not `call()`: a 409 here carries the counts that make the refusal
    // legible, and `call()` would already have failed the process before
    // this code got to read them.
    let res: Response;
    try {
      res = await fetch(`${BASE}/api/sessions/${target.id}/close`, {
        method: "POST",
        headers: { "x-bench-token": token(), "content-type": "application/json" },
        body: JSON.stringify({}),
      });
    } catch {
      fail(`no daemon answering at ${BASE}. Is Bench running?`);
    }
    if (res.status === 401) fail("the cockpit refused this token.");
    const body = await res.json().catch(() => ({}));

    if (res.status === 409) {
      const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
      const lost = [
        body.changes ? plural(body.changes, "uncommitted file") : null,
        body.unmergedCommits ? `${plural(body.unmergedCommits, "commit")} on no other branch` : null,
      ].filter(Boolean).join(" and ");
      // Never forced from here: destroying work a specialist cannot see the
      // consequences of is the cockpit's call, made by the developer looking
      // at the same warning this is.
      fail(`"${target.label}" has ${lost}. Closing would destroy that - ask the developer to close it from the cockpit if that's really what's wanted.`);
    }
    if (!res.ok) fail(body.error ?? `close returned ${res.status}`);

    process.stderr.write(`bench: closed ${target.label}.\n`);
    return;
  }

  if (command === "remote" && args[0] === "off") {
    // The daemon does the actual work - deregister the machine, empty its
    // commands/results/mirror/viewers subtree, forget the credential. This
    // is a thin wrapper so it can be typed rather than clicked through
    // Settings; see `RemoteController.disconnect` for what "off" means.
    await call("/api/remote", { method: "DELETE" });
    process.stderr.write("bench: remote is off. This machine is no longer reachable from anywhere else.\n");
    return;
  }

  /**
   * Stopping the daemon stops every specialist, including whichever one is
   * typing this - so the work is handed to a detached copy of this CLI and
   * this process returns immediately. It waits for turns to finish before it
   * stops anything, which is what makes it safe to run from inside a tab.
   */
  if (command === "restart") {
    askForRestart(HOME, args.includes("--build"), fileURLToPath(import.meta.url));
    process.stderr.write(
      "bench: restarting once turns are done."
      + (args.includes("--build") ? " Building first.\n" : "\n")
      + `  Progress: ${join(HOME, "restart.log")}\n`
      + `  The daemon's own output goes to ${join(HOME, "daemon.log")} from here.\n`,
    );
    return;
  }

  if (command === WORKER_COMMAND) {
    const home = process.env.BENCH_RESTART_HOME ?? HOME;
    const stamp = () => new Date().toISOString();
    const code = await runRestart({
      home,
      build: args.includes("--build"),
      base: BASE,
      token: token(),
      say: (line) => process.stdout.write(`${stamp()} bench restart: ${line}\n`),
    });
    process.exit(code);
  }

  process.stderr.write(
    "bench — the roster, from inside it\n\n"
    + "  bench ls [--all]              who is on this project; --all adds your other machines\n"
    + "  bench new <label> [--as <role>] [--model <id>]  open a tab, waiting to be told what to do\n"
    + '  bench tell <label> "<text>"   give one its next turn - its answer comes back to you\n'
    + '  bench tell <label>@<machine> "<text>"  the same, to one on another of your machines - no answer comes back by itself\n'
    + "  bench read <label>            the last thing a tab said, and its latest report\n"
    + "  bench publish <file>          upload a file and print a link anyone can open\n"
    + "  bench close <label>           done with a sub-agent you opened - shut it down\n"
    + "  bench remote off              stop being reachable from your other devices\n"
    + "  bench restart [--build]       stop the daemon and start it again\n",
  );
  process.exit(command ? 1 : 0);
}

await main();
