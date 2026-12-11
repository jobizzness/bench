import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile, mkdir, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirtyFiles, newlyChanged } from "../src/daemon/worktree-changes.js";

const exec = promisify(execFile);
async function repo() {
  const dir = await mkdtemp(join(tmpdir(), "bench-wt-"));
  await exec("git", ["init", "-q"], { cwd: dir });
  await writeFile(join(dir, "a.go"), "package a\n");
  await writeFile(join(dir, ".gitignore"), "node_modules/\n");
  await exec("git", ["add", "."], { cwd: dir });
  await exec("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "x"], { cwd: dir });
  return dir;
}

describe("files changed without the editor tools", () => {
  it("lists modified and new files, not ignored ones or Bench's own .bench/", async () => {
    const dir = await repo();
    await writeFile(join(dir, "a.go"), "package a // sed -i did this\n");
    await writeFile(join(dir, "b.go"), "package b\n");
    await mkdir(join(dir, "node_modules"));
    await writeFile(join(dir, "node_modules", "x.js"), "");
    await mkdir(join(dir, ".bench"));
    await writeFile(join(dir, ".bench", "probe.txt"), "");
    expect([...(await dirtyFiles(dir)).keys()].sort()).toEqual([join(dir, "a.go"), join(dir, "b.go")]);
  });

  it("counts only what changed after the turn began, and nothing announced already", async () => {
    const dir = await repo();
    await writeFile(join(dir, "dirty-before.go"), "x");          // the developer's own, before the turn
    const before = await dirtyFiles(dir);
    await writeFile(join(dir, "a.go"), "changed by a script\n");
    await writeFile(join(dir, "c.go"), "written by Edit\n");
    await utimes(join(dir, "dirty-before.go"), new Date(), new Date(Date.now() - 0)); // untouched content
    const now = await dirtyFiles(dir);
    const seen = new Map([[join(dir, "c.go"), Date.now() + 1000]]);  // the editor tool announced it
    const fresh = newlyChanged(before, now, seen).filter((p) => !p.endsWith("dirty-before.go"));
    expect(fresh).toEqual([join(dir, "a.go")]);
  });

  it("is empty, not an error, outside a git repo", async () => {
    expect((await dirtyFiles(await mkdtemp(join(tmpdir(), "bench-nogit-")))).size).toBe(0);
  });
});
