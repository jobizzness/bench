/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "http://localhost/?token=t" }
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

/**
 * The merged roster's remote half: nothing without a signed-in Firebase user,
 * and once there is one, rows from another machine's mirror show up tagged
 * with it. `firebase/firestore` is faked at the module boundary the same way
 * `remote-ui.test.tsx` fakes `firebase/auth` for `signInWithPopup` - a tiny
 * path-keyed pub/sub standing in for `onSnapshot`.
 */
const { listeners, currentUser, onSnapshotMock, updateDocMock, setDocMock } = vi.hoisted(() => ({
  listeners: new Map<string, (snap: unknown) => void>(),
  currentUser: { value: null as { uid: string } | null },
  onSnapshotMock: vi.fn((ref: { path: string }, cb: (s: unknown) => void) => {
    listeners.set(ref.path, cb);
    return () => listeners.delete(ref.path);
  }),
  updateDocMock: vi.fn(async () => {}),
  setDocMock: vi.fn(async () => {}),
}));

vi.mock("firebase/app", () => ({ initializeApp: vi.fn(() => ({})) }));
vi.mock("firebase/auth", () => ({ getAuth: vi.fn(() => ({ get currentUser() { return currentUser.value; } })) }));
vi.mock("firebase/firestore", () => ({
  getFirestore: vi.fn(() => ({})),
  doc: vi.fn((_db: unknown, path: string) => ({ path })),
  collection: vi.fn((_db: unknown, path: string) => ({ path })),
  onSnapshot: onSnapshotMock,
  updateDoc: updateDocMock,
  setDoc: setDocMock,
  deleteField: vi.fn(() => "DELETE_FIELD"),
  deleteDoc: vi.fn(async () => {}),
  persistentLocalCache: vi.fn(() => ({})),
  initializeFirestore: vi.fn(() => ({})),
}));

const { useRoster } = await import("../src/client/components/useRoster.js");
const { encode } = await import("../src/shared/remote-codec.js");
const { routeSession, getSessionMachine } = await import("../src/client/api.js");

function emitCollection(path: string, docs: Array<{ id: string; data: Record<string, unknown> }>) {
  listeners.get(path)?.({ docs: docs.map((d) => ({ id: d.id, data: () => d.data })) });
}

function emitDoc(path: string, data: Record<string, unknown> | null) {
  listeners.get(path)?.({ exists: () => data !== null, data: () => data });
}

let root: Root | null = null;
let host: HTMLElement | null = null;
let latest: {
  rows: any[]; live: boolean | null; wakingMachines: any[]; degradedMachines: any[]; workstations: any[]; activeMachineName: string | null;
} | null = null;

function Probe({ watching = null }: { watching?: string | null }) {
  latest = useRoster(watching);
  return null;
}

/**
 * `useRoster` asks its own daemon which machine it is before it subscribes
 * to anything, so it can leave that machine to the local socket rather than
 * relaying to it - see `useLocalMachineId.ts`. Answering "remote is off
 * here" excludes nothing, which is the shape every test in this file was
 * written against. `remote-self-machine.test.tsx` covers the exclusion
 * itself.
 */
function mount(watching: string | null = null): void {
  (globalThis as any).fetch = vi.fn(async () =>
    new Response(JSON.stringify({ machineId: null }), { status: 200 }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(<Probe watching={watching} />); });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  host?.remove();
  root = null;
  host = null;
  latest = null;
  listeners.clear();
  currentUser.value = null;
  onSnapshotMock.mockClear();
  updateDocMock.mockClear();
  setDocMock.mockClear();
});

describe("useRoster with nobody signed into Firebase", () => {
  it("never calls onSnapshot at all", async () => {
    mount();
    await act(async () => {});
    expect(onSnapshotMock).not.toHaveBeenCalled();
    expect(latest?.rows).toEqual([]);
  });
});

describe("useRoster with a signed-in Firebase user", () => {
  it("merges in a broadcast row from another machine's mirror", async () => {
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});

    emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() } }]);
    await act(async () => {});

    const rosterRow = {
      id: "s9", label: "far away", role: "specialist", branch: "b", isolated: true, project: "/p",
      model: "opus", status: "awaiting_decision", detail: "ready", latestReportSeq: null,
      answeredReportSeq: null, startedAt: null, tokens: 0, context: null, activity: [],
      spend: null, answeredBy: null, createdBy: null, pendingPrompt: null, broadcast: true,
    };
    emitDoc("users/u1/machines/m2/mirror/roster", { payload: encode([rosterRow]) });
    await act(async () => {});

    expect(latest?.rows).toHaveLength(1);
    expect(latest?.rows[0].id).toBe("s9");
    expect(latest?.rows[0].machine).toEqual({ id: "m2", name: "desktop", asleep: false });
  });

  it("names the active machine once a remote session is being watched, and clears it once nothing is", async () => {
    currentUser.value = { uid: "u1" };
    mount("s9");
    await act(async () => {});
    emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() } }]);
    await act(async () => {});
    emitDoc("users/u1/machines/m2/mirror/roster", {
      payload: encode([{ id: "s9", broadcast: true, machine: undefined } as any]),
    });
    await act(async () => {});

    expect(latest?.activeMachineName).toBe("desktop");
  });

  it("is null (this machine) when nothing remote is being watched", async () => {
    currentUser.value = { uid: "u1" };
    mount(null);
    await act(async () => {});
    expect(latest?.activeMachineName).toBeNull();
  });

  it("heartbeats every known machine once mounted", async () => {
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});
    emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() } }]);
    await act(async () => {});

    const [ref, field, data] = updateDocMock.mock.calls[0] as [{ path: string }, string, { watching: string }];
    expect(ref.path).toBe("users/u1/machines/m2/presence/state");
    expect(field).toMatch(/^viewers\./);
    expect(data.watching).toBe("");
  });

  it("heartbeats the owning machine immediately when its roster arrives for a watched session, without repeating on every mirror tick", async () => {
    currentUser.value = { uid: "u1" };
    mount("s9");
    await act(async () => {});
    emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() } }]);
    await act(async () => {});

    // Initial heartbeat before m2's roster arrived had watching: "".
    expect(updateDocMock).toHaveBeenCalledTimes(1);
    expect((updateDocMock.mock.calls[0] as any)[2].watching).toBe("");

    // Now m2's roster arrives containing s9 -> immediately sends watching: "s9".
    emitDoc("users/u1/machines/m2/mirror/roster", {
      payload: encode([{ id: "s9", broadcast: true } as any]),
    });
    await act(async () => {});
    expect(updateDocMock).toHaveBeenCalledTimes(2);
    expect((updateDocMock.mock.calls[1] as any)[2].watching).toBe("s9");

    // Subsequent mirror updates for the same session do not trigger extra heartbeats.
    emitDoc("users/u1/machines/m2/mirror/roster", {
      payload: encode([{ id: "s9", broadcast: true, detail: "next step" } as any]),
    });
    await act(async () => {});
    expect(updateDocMock).toHaveBeenCalledTimes(2);
  });

  it("marks a machine with no recent heartbeat as asleep", async () => {
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});
    emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() - 10 * 60_000 } }]);
    await act(async () => {});
    emitDoc("users/u1/machines/m2/mirror/roster", { payload: encode([{ id: "s9", broadcast: true } as any]) });
    await act(async () => {});

    expect(latest?.rows[0].machine.asleep).toBe(true);
  });
});

describe("degradedMachines", () => {
  it("names a machine whose mirror says it is degraded", async () => {
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});
    emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() } }]);
    await act(async () => {});
    emitDoc("users/u1/machines/m2/mirror/roster", { payload: encode([]), degraded: 1 });
    await act(async () => {});

    expect(latest?.degradedMachines).toEqual([expect.objectContaining({ id: "m2", name: "desktop", lastSeen: expect.any(Number) })]);
  });

  it("is empty when the mirror does not say it is degraded", async () => {
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});
    emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() } }]);
    await act(async () => {});
    emitDoc("users/u1/machines/m2/mirror/roster", { payload: encode([]), degraded: 0 });
    await act(async () => {});

    expect(latest?.degradedMachines).toEqual([]);
  });
});

describe("wakingMachines", () => {
  it("lists a machine that is running but has not mirrored anything yet", async () => {
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});
    emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() } }]);
    await act(async () => {});
    // No mirror/roster doc emitted for m2 at all - the idling gap.

    expect(latest?.wakingMachines).toEqual([expect.objectContaining({ id: "m2", name: "desktop", lastSeen: expect.any(Number) })]);
    expect(latest?.workstations.filter((s) => !s.here).map((s) => s.state)).toEqual(["waking"]);
  });

  it("stops saying so once waking could no longer explain it", async () => {
    // A machine that is up with nothing broadcast looks exactly like one that
    // is about to speak, and used to be called waking for as long as the page
    // stayed open.
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});
    vi.useFakeTimers();
    try {
      await act(async () => {
        emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() } }]);
      });
      expect(latest?.wakingMachines).toHaveLength(1);

      await act(async () => { vi.advanceTimersByTime(91_000); });
      expect(latest?.wakingMachines).toEqual([]);
      expect(latest?.workstations.filter((s) => !s.here).map((s) => s.state)).toEqual(["quiet"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not call a genuinely asleep machine waking", async () => {
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});
    emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() - 10 * 60_000 } }]);
    await act(async () => {});

    expect(latest?.wakingMachines).toEqual([]);
  });

  it("is empty once the machine has mirrored something", async () => {
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});
    emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() } }]);
    await act(async () => {});
    emitDoc("users/u1/machines/m2/mirror/roster", { payload: encode([]) });
    await act(async () => {});

    expect(latest?.wakingMachines).toEqual([]);
  });
});

describe("routing latch (#126)", () => {
  /**
   * Regression for #126. When a session appeared in the remote roster it
   * was added to `sessionMachine` in api.ts; when it later disappeared
   * the entry was never removed, so `authFetch` continued routing every
   * request for that session through Firestore instead of the local socket.
   * The fix: `useRemoteRoster` now diffs its previous `rows` on every
   * update and calls `routeSession(id, null)` for any id that dropped off.
   */
  it("un-routes a session that drops off the remote roster", async () => {
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});

    // A remote machine appears with one session.
    emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() } }]);
    await act(async () => {});
    emitDoc("users/u1/machines/m2/mirror/roster", {
      payload: encode([{ id: "s-remote", broadcast: true } as any]),
    });
    await act(async () => {});

    // Session is now routed to m2.
    expect(getSessionMachine("s-remote")).toEqual({ uid: "u1", machineId: "m2" });

    // The session disappears from the mirror (specialist finished, etc.).
    emitDoc("users/u1/machines/m2/mirror/roster", { payload: encode([]) });
    await act(async () => {});

    // Routing entry must have been cleared - next request goes direct.
    expect(getSessionMachine("s-remote")).toBeNull();
  });

  it("does not clear a session that moved to a different machine", async () => {
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});

    emitCollection("users/u1/machines", [
      { id: "m2", data: { name: "desktop", lastSeen: Date.now() } },
      { id: "m3", data: { name: "laptop", lastSeen: Date.now() } },
    ]);
    await act(async () => {});

    // Session starts on m2.
    emitDoc("users/u1/machines/m2/mirror/roster", {
      payload: encode([{ id: "s-move", broadcast: true } as any]),
    });
    await act(async () => {});
    expect(getSessionMachine("s-move")).toEqual({ uid: "u1", machineId: "m2" });

    // Session appears on m3 and vanishes from m2 in the same update cycle.
    emitDoc("users/u1/machines/m3/mirror/roster", {
      payload: encode([{ id: "s-move", broadcast: true } as any]),
    });
    emitDoc("users/u1/machines/m2/mirror/roster", { payload: encode([]) });
    await act(async () => {});

    // Must be routed to m3, not cleared to null.
    expect(getSessionMachine("s-move")).toEqual({ uid: "u1", machineId: "m3" });
  });

  it("never routes a session through Firestore if present on local roster", async () => {
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});

    // Remote machine mirrors a session id "s-local".
    emitCollection("users/u1/machines", [{ id: "m2", data: { name: "desktop", lastSeen: Date.now() } }]);
    await act(async () => {});
    emitDoc("users/u1/machines/m2/mirror/roster", {
      payload: encode([{ id: "s-local", broadcast: true } as any]),
    });
    await act(async () => {});

    // Now pretend s-local is also on local roster (e.g. delivered over local socket).
    // Marking it on local socket must unroute it so requests go direct to 127.0.0.1.
    routeSession("s-local", null);
    expect(getSessionMachine("s-local")).toBeNull();
  });
});



describe("the same session mirrored by two machine documents (#213)", () => {
  /**
   * One laptop that minted a new machine id leaves its old document - and
   * that document's `mirror/roster` - on the account. A cockpit with no
   * local rows to dedupe against used to draw every specialist twice.
   */
  it("shows the session once, owned by the machine seen most recently", async () => {
    currentUser.value = { uid: "u1" };
    mount();
    await act(async () => {});
    const now = Date.now();
    emitCollection("users/u1/machines", [
      { id: "m-old", data: { name: "workstation", lastSeen: now - 14 * 60_000 } },
      { id: "m-new", data: { name: "workstation", lastSeen: now } },
    ]);
    await act(async () => {});
    const payload = encode([{ id: "s1", broadcast: true } as any, { id: "s2", broadcast: true } as any]);
    emitDoc("users/u1/machines/m-old/mirror/roster", { payload });
    emitDoc("users/u1/machines/m-new/mirror/roster", { payload });
    await act(async () => {});

    expect(latest?.rows.map((r) => r.id)).toEqual(["s1", "s2"]);
    expect(latest?.rows.every((r) => r.machine.id === "m-new" && r.machine.asleep === false)).toBe(true);
    expect(getSessionMachine("s1")).toEqual({ uid: "u1", machineId: "m-new" });
  });

  it("sends the watched session's heartbeat to the live machine, not the stale one", async () => {
    currentUser.value = { uid: "u1" };
    mount("s1");
    await act(async () => {});
    const now = Date.now();
    // The stale entry listed first - the order the old code trusted.
    emitCollection("users/u1/machines", [
      { id: "m-old", data: { name: "workstation", lastSeen: now - 14 * 60_000 } },
      { id: "m-new", data: { name: "workstation", lastSeen: now } },
    ]);
    await act(async () => {});
    const payload = encode([{ id: "s1", broadcast: true } as any]);
    emitDoc("users/u1/machines/m-old/mirror/roster", { payload });
    emitDoc("users/u1/machines/m-new/mirror/roster", { payload });
    await act(async () => {});

    const watched = (updateDocMock.mock.calls as any[])
      .filter((call) => call[2].watching === "s1")
      .map((call) => call[0].path);
    expect(watched).toEqual(["users/u1/machines/m-new/presence/state"]);
  });
});
