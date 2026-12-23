/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "http://localhost/?token=t" }
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PowerSection } from "../src/client/components/PowerSection.js";
import { pickTargets, placeTargets, powerControls, type PowerTarget } from "../src/client/power.js";
import type { Workstation } from "../src/client/workstations.js";

const target = (over: Partial<PowerTarget> = {}): PowerTarget => ({
  name: "workstation", label: "Cloud workstation", matchHostname: "ws", state: "off", line: "", checkedAt: Date.now() - 120_000,
  canForce: false, running: null, last: null, output: [],
  controller: { name: "DESKTOP", ref: null, asleep: false }, reportedAt: 1, ...over,
});
const station = (over: Partial<Workstation> = {}): Workstation => ({
  id: "ws", name: "ws.asia-southeast1-a.c.p.internal", here: false, state: "asleep", lastSeen: 1, platform: "linux", version: "0.1.0",
  slow: false, ref: { uid: "u", machineId: "ws" }, ...over,
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("which buttons a state gets", () => {
  it("offers Start when off, Shut down when running, and neither while it changes", () => {
    expect(powerControls(target({ state: "off" }))).toMatchObject({ start: true, stop: false, check: true });
    expect(powerControls(target({ state: "running" }))).toMatchObject({ start: false, stop: true, check: true });
    expect(powerControls(target({ state: "starting" }))).toMatchObject({ start: false, stop: false });
    expect(powerControls(target({ state: "stopping" }))).toMatchObject({ start: false, stop: false });
    // Unknown offers both, so an unparsed status cannot lock you out (#227).
    expect(powerControls(target({ state: "unknown" }))).toMatchObject({ start: true, stop: true, check: true });
  });

  it("offers nothing while an action runs, or when the controller is offline", () => {
    const busy = powerControls(target({ state: "running", running: { action: "stop", since: 1 } }));
    expect(busy).toMatchObject({ start: false, stop: false, check: false, force: false });
    const offline = powerControls(target({ controller: { name: "DESKTOP", ref: null, asleep: true } }));
    expect(offline).toMatchObject({ start: false, stop: false, check: false, note: "Controller offline." });
  });

  it("offers Shut down anyway only after a refused stop and only with stopForce", () => {
    const refused = { action: "stop" as const, code: 2, at: 1 };
    expect(powerControls(target({ state: "running", last: refused, canForce: true })).force).toBe(true);
    expect(powerControls(target({ state: "running", last: refused, canForce: false })).force).toBe(false);
    expect(powerControls(target({ state: "running", canForce: true })).force).toBe(false);
    expect(powerControls(target({ state: "off", last: refused, canForce: true })).force).toBe(false);
  });
});

describe("placing targets", () => {
  it("puts a target on the machine its hostname names, and leaves the rest alone", () => {
    const { byStation, alone } = placeTargets([station()], [target(), target({ name: "other", matchHostname: "elsewhere" })]);
    expect(byStation.get("ws")?.name).toBe("workstation");
    expect(alone.map((t) => t.name)).toEqual(["other"]);
  });

  it("matches by the document's own hostname too", () => {
    const { byStation } = placeTargets([station({ name: "My Workstation", host: "WS" })], [target()]);
    expect(byStation.size).toBe(1);
  });

  it("believes whichever controller reported last", () => {
    const a = { name: "A", ref: null, asleep: false };
    const b = { name: "B", ref: { uid: "u", machineId: "b" }, asleep: false };
    const picked = pickTargets([
      { controller: a, reportedAt: 5, targets: [target({ state: "off" })] },
      { controller: b, reportedAt: 9, targets: [target({ state: "running" })] },
    ]);
    expect(picked).toHaveLength(1);
    expect(picked[0].controller.name).toBe("B");
    expect(picked[0].state).toBe("running");
  });
});

describe("the power section", () => {
  let host: HTMLElement;
  let root: Root;
  let act_: ReturnType<typeof vi.fn>;
  beforeEach(() => { host = document.body.appendChild(document.createElement("div")); root = createRoot(host); act_ = vi.fn(async () => null); });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  const show = (t: PowerTarget) => act(() => root.render(<PowerSection target={t} act={act_ as any} />));
  const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement | undefined;

  it("shows the state, when it was checked and through whom", () => {
    show(target());
    expect(host.textContent).toContain("Off");
    expect(host.textContent).toContain("last checked 2m ago");
    expect(host.textContent).toContain("through DESKTOP");
    expect(button("Start")).toBeDefined();
    expect(button("Shut down")).toBeUndefined();
  });

  it("starts with one press", async () => {
    show(target());
    await act(async () => { button("Start")!.click(); });
    expect(act_).toHaveBeenCalledWith(expect.objectContaining({ name: "workstation" }), "start");
  });

  it("asks before shutting down", async () => {
    show(target({ state: "running" }));
    await act(async () => { button("Shut down")!.click(); });
    expect(act_).not.toHaveBeenCalled();
    await act(async () => { button("Keep it running")!.click(); });
    expect(button("Shut down")).toBeDefined();
    await act(async () => { button("Shut down")!.click(); });
    await act(async () => { button("Shut down now")!.click(); });
    expect(act_).toHaveBeenCalledWith(expect.anything(), "stop");
  });

  it("disables everything and shows output while an action runs", () => {
    show(target({ state: "starting", running: { action: "start", since: 1 }, output: ["Waiting for logins..."] }));
    expect(button("Start")).toBeUndefined();
    expect(button("Starting")!.disabled).toBe(true);
    expect(host.querySelector("pre")?.textContent).toBe("Waiting for logins...");
  });

  it("shows a refusal and offers Shut down anyway when configured", async () => {
    show(target({
      state: "running", canForce: true, last: { action: "stop", code: 2, at: 1 }, output: ["specialists still working"],
    }));
    expect(host.textContent).toContain("specialists still working");
    await act(async () => { button("Shut down anyway")!.click(); });
    expect(act_).toHaveBeenCalledWith(expect.anything(), "stopForce");
  });

  it("hides Shut down anyway without stopForce", () => {
    show(target({ state: "running", canForce: false, last: { action: "stop", code: 2, at: 1 }, output: ["specialists still working"] }));
    expect(host.textContent).toContain("specialists still working");
    expect(button("Shut down anyway")).toBeUndefined();
  });

  it("says the controller is offline and offers no buttons", () => {
    show(target({ controller: { name: "DESKTOP", ref: null, asleep: true } }));
    expect(host.textContent).toContain("Controller offline.");
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });
});
