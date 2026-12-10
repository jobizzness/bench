import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { evaluateCommit } from "../gates/commit-attribution.js";
import { stopDecision } from "../gates/report-check.js";

/**
 * Invoked by Claude Code as a hook command. Reads the hook payload as JSON
 * on stdin, writes a decision as JSON on stdout, exits 0.
 *
 * Output contracts verified against claude 2.1.238:
 *   PreToolUse -> { hookSpecificOutput: { hookEventName, permissionDecision, permissionDecisionReason } }
 *
 * Emitting nothing means "no opinion" and the tool call proceeds.
 */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  const gate = process.argv[2];
  const raw = await readStdin();

  let payload: Record<string, any> = {};
  try {
    payload = JSON.parse(raw);
  } catch {
    // An unreadable payload must never wedge the agent. Stay silent.
    return;
  }

  // Stop: { decision: "block", reason } sends the agent back with the reason
  // as its next instruction; nothing lets the turn end.
  if (gate === "report-check") {
    const id = process.env.BENCH_SESSION_ID;
    const base = process.env.BENCH_URL;
    if (!id || !base) return;
    const home = process.env.BENCH_HOME ?? join(homedir(), ".bench");
    const token = (await readFile(join(home, "token"), "utf8")).trim();
    const res = await fetch(new URL(`/api/sessions/${id}/turn-check`, base), {
      headers: { "x-bench-token": token }, signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return;
    const { dir, edited } = await res.json() as { dir: string; edited: string[] };
    const reportHtml = await readFile(join(dir, "report.html"), "utf8").catch(() => null);
    const decision = stopDecision({ edited, reportHtml, dir, alreadySentBack: payload.stop_hook_active === true });
    if (decision.block) process.stdout.write(JSON.stringify({ decision: "block", reason: decision.reason }));
    return;
  }

  if (gate === "commit-attribution") {
    const command = String(payload.tool_input?.command ?? "");
    const { deny, reason } = evaluateCommit(command);
    if (!deny) return;

    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      }),
    );
    return;
  }

}

main().catch(() => {
  // A crashing gate must fail open, never leave a session stuck.
  process.exit(0);
});
