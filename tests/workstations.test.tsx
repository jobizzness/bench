/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "http://localhost/?token=t" }
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as api from "../src/client/api.js";
import { BenchProvider } from "../src/client/components/context.js";
import { NewSessionDialog } from "../src/client/components/NewSessionDialog.js";
import { Workstations } from "../src/client/components/Workstations.js";
import { Row } from "../src/client/components/Row.js";
import { machinesDiffer, rowsOn, shortName, type Workstation } from "../src/client/workstations.js";
import { row } from "./helpers/cockpit.js";

const station = (over: Partial<Workstation> = {}): Workstation => ({
  id: "desk", name: "DESKTOP", here: false, state: "awake", lastSeen: Date.now(),
  platform: "linux", version: "0.1.0", slow: false, ref: { uid: "u1", machineId: "desk" }, ...over,
});
const cloud = station({ id: "ws", name: "ws.asia-southeast1-a.c.p.internal", ref: { uid: "u1", machineId: "ws" } });
const on = (id: string, over = {}) => row({ id, label: id, machine: { id: "desk", name: "DESKTOP", asleep: false }, ...over });

describe("what a machine is called", () => {
  it("takes the first word of a cloud VM's address, and leaves a real name alone", () => {
    expect(shortName(cloud.name)).toBe("ws");
    expect(shortName("DESKTOP-SI99DJ6")).toBe("DESKTOP-SI99DJ6");
    expect(shortName("matarr.v2")).toBe("matarr.v2");
  });

  it("puts a row with no machine on the one serving the page", () => {
    const here = station({ id: null, here: true, ref: null });
    expect(rowsOn(here, [row({ id: "a" }), on("b")]).map((r) => r.id)).toEqual(["a"]);
    expect(rowsOn(station(), [row({ id: "a" }), on("b")]).map((r) => r.id)).toEqual(["b"]);
  });

  it("only counts machines as differing when they do", () => {
    expect(machinesDiffer([on("a"), on("b")])).toBe(false);
    expect(machinesDiffer([on("a"), row({ id: "c" })])).toBe(true);
  });
});

let host: HTMLElement;
let root: Root;
let sent: Array<{ path: string; body: any; opts: any }>;
beforeEach(() => {
  sent = [];
  const proto = HTMLDialogElement.prototype as any;
  proto.showModal ??= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  proto.close ??= function (this: HTMLDialogElement) { this.removeAttribute("open"); };
  vi.spyOn(api, "postJson").mockImplementation(async (path: string, body: unknown, opts?: any) => {
    sent.push({ path, body, opts });
    return new Response(JSON.stringify({ id: "s-new" }), { status: 200 });
  });
  vi.spyOn(api, "authFetch").mockImplementation(async (_path: string, _init?: RequestInit, opts?: any) =>
    new Response(JSON.stringify({ projects: [{ name: opts?.machine?.machineId ?? "none", path: `/p/${opts?.machine?.machineId}` }] })));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

async function draw(workstations: Workstation[], rows: ReturnType<typeof row>[], child: React.ReactNode): Promise<void> {
  await act(async () => {
    root.render(
      <BenchProvider
        state={{ rows, selectedId: null, live: null, justAnswered: new Set(), newIds: new Set(), workstations }}
        actions={{ select: () => {}, closeSpecialist: () => {} }}
      >{child}</BenchProvider>,
    );
  });
}
const page = <Workstations onNewOn={() => {}} signedIn onSignIn={() => {}} onBack={() => {}} />;
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); };
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name);
const type = async (el: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("the workstations page", () => {
  it("draws a machine with who is on it", async () => {
    await draw([station()], [on("retry")], page);
    expect(host.querySelector(".station-state")!.textContent).toBe("Awake");
    expect(host.querySelector(".station-row-name")!.textContent).toBe("retry");
  });

  it("says a quiet machine is up with nothing shared, not that it is waking", async () => {
    await draw([station({ state: "quiet" })], [], page);
    expect(host.textContent).toContain("Awake");
    expect(host.textContent).toContain("nothing on it is shared");
  });

  it("renames a machine by asking that machine", async () => {
    await draw([cloud], [], page);
    await click(button("Rename"));
    await type(host.querySelector(".station-rename")!, "Cloud");
    await click(button("Save name"));
    expect(sent).toEqual([{ path: "/api/remote/machine", body: { name: "Cloud" }, opts: { machine: cloud.ref } }]);
  });

  it("offers to remove only a machine that has gone, and asks first", async () => {
    await draw([station(), station({ id: "old", name: "old", state: "asleep" })], [], page);
    expect(host.querySelectorAll('[data-state="awake"] .station-actions button')).toHaveLength(2);
    expect(button("New specialist here")).toBeDefined();

    await click(button("Remove from list"));
    expect(button("Remove")).toBeDefined();
    await click(button("Keep it"));
    expect(button("Remove from list")).toBeDefined();
  });
});

describe("the machine on a roster row", () => {
  const badge = () => host.querySelector(".badge-machine");
  it("is not said when every row would say the same", async () => {
    await draw([station()], [on("a"), on("b")], <Row row={on("a")} selected={false} />);
    expect(badge()).toBeNull();
  });
  it("is said when it tells rows apart, and when it has gone quiet", async () => {
    await draw([station()], [on("a"), row({ id: "c" })], <Row row={on("a")} selected={false} />);
    expect(badge()!.textContent).toBe("DESKTOP");

    const asleep = on("a", { machine: { id: "desk", name: "DESKTOP", asleep: true } });
    await draw([station()], [asleep], <Row row={asleep} selected={false} />);
    expect(badge()).not.toBeNull();
  });
  it("is never said on a sub-agent's row, which runs where its opener does (#222)", async () => {
    await draw([station()], [on("a"), row({ id: "c" })], <Row row={on("a")} selected={false} nested />);
    expect(badge()).toBeNull();

    const asleep = on("a", { machine: { id: "desk", name: "DESKTOP", asleep: true } });
    await draw([station()], [asleep], <Row row={asleep} selected={false} nested />);
    expect(badge()).toBeNull();
  });
});

describe("choosing where a new specialist runs", () => {
  const dialog = (on: string | null = null) => <NewSessionDialog open on={on} onClose={() => {}} />;
  const picked = () => host.querySelector<HTMLInputElement>("#f-stations :checked")?.value;

  it("asks nothing when there is only one machine", async () => {
    await draw([station()], [], dialog());
    expect(host.querySelector("#f-stations")).toBeNull();
  });

  it("leaves out a machine that is asleep", async () => {
    await draw([station(), cloud, station({ id: "old", state: "asleep" })], [], dialog());
    expect(host.querySelectorAll("#f-stations input")).toHaveLength(2);
  });

  it("creates it on the machine it was asked for, broadcast so it can be seen", async () => {
    await draw([station({ here: true, ref: null }), cloud], [], dialog("ws"));
    expect(picked()).toBe("ws");
    // The projects are that machine's, not this one's.
    expect(host.querySelector("#project-list option")!.getAttribute("value")).toBe("ws");

    await type(host.querySelector("#f-project")!, "ws");
    await type(host.querySelector("#f-label")!, "Tidy up");
    await click(host.querySelector("#f-create"));

    expect(sent[0].opts.machine).toEqual(cloud.ref);
    expect(sent[0].body.broadcast).toBe(true);
    expect(api.getSessionMachine("s-new")).toEqual(cloud.ref);
  });

  it("starts on this computer, and does not broadcast what it makes there", async () => {
    await draw([station({ here: true, ref: null }), cloud], [], dialog());
    expect(picked()).toBe("desk");

    await type(host.querySelector("#f-project")!, "none");
    await type(host.querySelector("#f-label")!, "Tidy up");
    await click(host.querySelector("#f-create"));
    expect(sent[0].opts.machine).toBeNull();
    expect(sent[0].body.broadcast).toBeUndefined();
  });
});
