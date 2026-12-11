import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Files an agent changed without the editor tools.
 *
 * Bench used to learn about an edit only from the agent's own Write/Edit
 * tool calls. A `sed -i`, a heredoc or a script changes the file on disk just
 * the same and said nothing - so VS Code never opened it, and the turn did not
 * owe a report for it. Diffing the worktree's `git status` while a turn runs
 * catches every change however it was made; the editor-tool events stay the
 * fast path, and these fill in what they miss.
 */

/** Every changed or new file git reports (ignored files - node_modules, dist -
 * never appear), with its modification time. Bench's own .bench/ is left
 * out, as the editor-tool path already does. */
export async function dirtyFiles(dir: string): Promise<Map<string, number>> {
  const files = new Map<string, number>();
  let out = "";
  try {
    out = (await run("git", ["status", "--porcelain", "-z", "--untracked-files=all"], { cwd: dir, maxBuffer: 8 * 1024 * 1024 })).stdout;
  } catch {
    return files;
  }
  const records = out.split("\0");
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record.length < 4) continue;
    const status = record.slice(0, 2);
    const rel = record.slice(3);
    // A rename carries its old path as the next record.
    if (status.startsWith("R") || status.startsWith("C")) i++;
    if (status.includes("D")) continue;
    if (rel.startsWith(".bench/") || rel.includes("/.bench/")) continue;
    const full = join(dir, rel);
    try {
      files.set(full, (await stat(full)).mtimeMs);
    } catch {
      // Gone between git looking and us looking.
    }
  }
  return files;
}

/**
 * What changed since `before`: paths that are new to the list, or whose
 * modification time moved. `seen` holds the time each path was last
 * announced, by either route, so an editor-tool edit is not announced twice.
 */
export function newlyChanged(before: Map<string, number>, now: Map<string, number>, seen: Map<string, number>): string[] {
  const fresh: string[] = [];
  for (const [path, mtime] of now) {
    if (before.get(path) === mtime) continue;
    if ((seen.get(path) ?? -1) >= mtime) continue;
    fresh.push(path);
  }
  return fresh;
}
