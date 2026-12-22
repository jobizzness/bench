/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "http://localhost/?token=t" }
 */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { showProject, hideProject } from "../src/client/hidden.js";
import { bootCockpit, row, type Cockpit } from "./helpers/cockpit.js";

/** Finding somebody on a long roster without scrolling for them. */

const bench = [
  row({ id: "a1", label: "rework", project: "/w/jobizzness", status: "working" }),
  row({ id: "a2", label: "anda-go", project: "/w/jobizzness" }),
  row({ id: "b1", label: "Anda PM", project: "/w/anda" }),
  row({ id: "b2", label: "cs-manager", project: "/w/anda", status: "working", createdBy: "b1" }),
  row({ id: "c1", label: "Launch", project: "/w/realpeep", latestReportSeq: 1 }),
  row({ id: "d1", label: "docs", project: "/w/enp" }),
];

let ui: Cockpit;
beforeEach(() => localStorage.clear());
afterEach(() => { ui?.unmount(); showProject("/w/enp"); localStorage.clear(); history.pushState({}, "", "/?token=t"); });

const field = () => ui.$<HTMLInputElement>("#find")!;
const labels = () => ui.$$(".row .label-name").map((el) => el.textContent);
const show = (id: string) => ui.click(ui.$(`[data-show="${id}"]`));
const aimed = () => ui.$(".row[data-aimed] .label-name")?.textContent;
const boot = async (rows = bench) => { ui = await bootCockpit({ rows }); };

describe("looking for somebody", () => {
  it("is a key away, even with the caret in another field", async () => {
    await boot();
    await ui.open("rework");
    await ui.run(() => { (ui.$("#composer-text") as HTMLElement).focus(); });
    await ui.run(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(field());
  });

  it("narrows as you type, and opens the best answer on Enter", async () => {
    await boot();
    await ui.type(field(), "anda");
    // The project of that name, ahead of somebody named after it elsewhere.
    expect(labels()).toEqual(["Anda PM", "cs-manager", "anda-go"]);
    expect(aimed()).toBe("Anda PM");

    await ui.pressIn(field(), "ArrowDown");
    expect(aimed()).toBe("cs-manager");
    await ui.pressIn(field(), "Enter");
    expect(location.pathname).toBe("/s/b2");
    expect(field().value).toBe("");
    expect(labels()).toHaveLength(6);
  });

  it("opens folded projects to show what is in them, and leaves the folds as they were", async () => {
    await boot();
    await ui.click(ui.$("#fold-all"));
    const open = () => ui.$$("details.group").filter((g) => (g as HTMLDetailsElement).open).length;
    expect(open()).toBe(0);

    await ui.type(field(), "launch");
    expect(open()).toBe(1);
    await ui.pressIn(field(), "Escape");
    expect(open()).toBe(0);
    expect(JSON.parse(localStorage.getItem("bench:folded-projects")!)).toHaveLength(4);
  });

  it("finds somebody in a hidden project, and offers to put it back", async () => {
    await boot();
    await ui.run(() => hideProject("/w/enp"));
    expect(labels()).not.toContain("docs");

    await ui.type(field(), "docs");
    expect(labels()).toEqual(["docs"]);
    await ui.click(ui.$(".hide-project"));
    await ui.type(field(), "");
    expect(labels()).toContain("docs");
  });

  it("offers to start one where there is nobody", async () => {
    await boot();
    await ui.type(field(), "teledoctor");
    expect(ui.$("#find-nobody")!.textContent).toContain("Nobody matches");
    await ui.click(ui.$("#find-nobody button"));
    expect(ui.$<HTMLInputElement>("#f-project")!.value).toBe("teledoctor");
  });

  it("cannot be dragged into a new order while only some of it is showing", async () => {
    // It would save the order of the few on screen as the order of them all.
    await boot();
    expect(ui.$(".grip")).not.toBeNull();
    await ui.type(field(), "anda");
    expect(ui.$(".grip")).toBeNull();
  });
});

describe("cutting it down", () => {
  it("shows only who is working, each with its project", async () => {
    await boot();
    await show("working");
    expect(labels()).toEqual(["cs-manager", "rework"]);
    expect(ui.$$(".meta-place").map((el) => el.textContent)).toEqual(["anda", "jobizzness"]);
    expect(ui.$("details.group")).toBeNull();
  });

  it("shows who needs you, hidden project or not", async () => {
    await boot([...bench, row({ id: "d2", label: "invoice", project: "/w/enp", latestReportSeq: 2 })]);
    await ui.run(() => hideProject("/w/enp"));
    await show("needs");
    expect(labels()).toEqual(["invoice", "Launch"]);
  });

  it("is not offered while the list is short enough to read", async () => {
    await boot(bench.slice(0, 3));
    expect(ui.$("#find")).not.toBeNull();
    expect(ui.$("#find-shows")).toBeNull();
  });
});

describe("a folded project", () => {
  it("still says who is doing what", async () => {
    await boot();
    await ui.click(ui.$("#fold-all"));
    const pips = [...ui.$$("details.group")[2].querySelectorAll<HTMLElement>(".pips i")];
    expect(pips.map((pip) => pip.dataset.status)).toEqual(["working", "awaiting_decision"]);
  });
});
