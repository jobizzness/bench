import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

/**
 * What makes two checkouts on two machines the same project: where they were
 * cloned from, as `host/owner/repo`. The path differs from laptop to laptop
 * and so does the way the remote is written - over ssh here, https with a
 * token there - so everything but the address itself is dropped, credentials
 * first: this string travels to the other machine (#231).
 *
 * Null for anything that is not a network address. A folder path is only
 * meaningful on the machine it is on, and two machines can share one by luck.
 */
export function projectKeyOf(remote: string): string | null {
  const trimmed = remote.trim();
  let host: string;
  let path: string;
  const url = /^(?:https?|ssh|git):\/\/(?:[^/@]*@)?([^/:@]+)(?::\d+)?\/(.+)$/i.exec(trimmed);
  const scp = /^(?:[^/:@]+@)?([^/:@]+):(?!\/\/)(.+)$/.exec(trimmed);
  if (url) [, host, path] = url;
  // A single letter before the colon is a Windows drive, not a host.
  else if (scp && !trimmed.includes("://") && scp[1].length > 1) [, host, path] = scp;
  else return null;
  const clean = path.replace(/[?#].*$/, "").replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  if (clean === "" || clean.includes("@")) return null;
  return `${host}/${clean}`.toLowerCase();
}

/** The project key of a checkout, or null when it has no origin to go by. */
export async function readProjectKey(project: string): Promise<string | null> {
  try {
    const { stdout } = await exec("git", ["-C", project, "remote", "get-url", "origin"], { timeout: 5_000 });
    return projectKeyOf(stdout);
  } catch {
    return null;
  }
}
