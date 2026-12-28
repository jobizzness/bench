/**
 * What a command from the relay may run (#234, #235).
 *
 * An allow list: these are the calls a cockpit makes to a machine it is not
 * served by, and the two another machine's daemon makes. A route the daemon
 * gains stays refused over the relay until it is added here.
 */
const SESSION = "/api/sessions/[^/]+";

const ALLOWED: ReadonlyArray<readonly [method: string, pathname: RegExp]> = ([
  ["GET", `${SESSION}/(thread|plan|refs|github|report/\\d+)`],
  ["POST", `${SESSION}/(message|answer|dispatch|decline|stop|close|clear|broadcast|label|model|reasoning-effort|role|review|share)`],
  ["GET", "/r/[^/]+/\\d+/(report|reply)\\.html"],
  ["POST", "/api/sessions"],
  ["GET", "/api/(projects|settings|addresses|headroom|usage|spend|turn-shape|remote)"],
  ["GET", "/api/openrouter/(keys|usage|models)"],
  ["GET", "/api/antigravity/models"],
  ["POST", "/api/settings"],
  ["POST", "/api/editor/target"],
  ["DELETE", "/api/remote"],
  ["POST", "/api/remote/machine"],
  ["POST", "/api/power/[^/]+/[^/]+"],
  ["GET", "/api/peers/tabs"],
  ["POST", "/api/peers/inbox"],
] as const).map(([method, pattern]) => [method, new RegExp(`^${pattern}$`)] as const);

export function isRelayable(method: string, pathname: string): boolean {
  return ALLOWED.some(([allowed, pattern]) => allowed === method && pattern.test(pathname));
}

/**
 * A relayed path as `fetch` will send it: `.` and `..` segments resolved,
 * `%2e` and backslashes included. Checking this and then running this is what
 * stops one path being approved and another run.
 *
 * `null` for anything not starting with `/`, which appended to an origin
 * would change the host or port rather than name a route.
 */
export function relayTarget(path: string): { pathname: string; search: string } | null {
  if (!path.startsWith("/")) return null;
  try {
    const { pathname, search } = new URL(`http://127.0.0.1:7420${path}`);
    return { pathname, search };
  } catch {
    return null;
  }
}
