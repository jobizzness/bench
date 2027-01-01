/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "http://localhost/?token=t" }
 */
import { act } from "react";
import { describe, it, expect, afterEach } from "vitest";
import { bootCockpit, row, type Cockpit } from "./helpers/cockpit.js";
import { waitFor } from "./helpers/wait-for.js";

/**
 * House rules are instructions to a model, so the only honest way to show
 * what they will do is to show the words the specialist receives. The preview
 * is composed by the same function the daemon uses, and these tests are what
 * stops the two drifting apart.
 */

let ui: Cockpit;
afterEach(() => {
  ui?.unmount();
  history.pushState({}, "", "/?token=t");
});

const saved = () => ui.sent.find((s) => s.url.endsWith("/api/settings"));
const framing = () => ui.$("#s-framing")!.textContent ?? "";

import { Settings } from "../src/shared/settings.js";

async function open(settings?: Partial<Settings>): Promise<void> {
  ui = await bootCockpit({ rows: [row()], settings: { codingStyle: "", workflowRules: "", ...settings } });
  await ui.click(ui.$("#open-settings"));
  await waitFor(() => ui.$("#s-style"), "the rules page");
}

describe("the house rules page", () => {
  it("opens on what is already saved, not on an empty box", async () => {
    // An empty box that then saves is how a developer loses the rules they
    // wrote last week.
    await open({ codingStyle: "comments say why", workflowRules: "run the tests" });

    expect(ui.$<HTMLTextAreaElement>("#s-style")!.value).toBe("comments say why");
    expect(ui.$<HTMLTextAreaElement>("#s-workflow")!.value).toBe("run the tests");
  });

  it("shows what a specialist is told, in the specialist's words", async () => {
    await open({ codingStyle: "comments say why", workflowRules: "" });

    expect(framing()).toContain("Coding style:\ncomments say why");
    expect(framing()).not.toContain("Workflow:");
  });

  it("updates that preview as you type, before anything is saved", async () => {
    await open();
    await ui.type(ui.$("#s-workflow"), "never touch a migration");

    expect(framing()).toContain("never touch a migration");
    expect(saved()).toBeUndefined();
  });

  it("says plainly that empty rules send nothing at all", async () => {
    await open();
    expect(framing()).toContain("Nothing.");
  });

  it("saves both fields", async () => {
    await open();
    await ui.type(ui.$("#s-style"), "terse");
    await ui.type(ui.$("#s-workflow"), "verify first");
    await ui.click(ui.$("#s-save"));

    // Exact rather than a subset, on purpose: the page sends the whole
    // settings object back, so this is the one assertion that notices a field
    // being added to it or quietly dropped from it. `reasoningEffort` is here
    // because it is the default the dialog was seeded with, not because
    // anything was typed - see the round-trip test below.
    expect(saved()!.body).toEqual({
      codingStyle: "terse", workflowRules: "verify first", reviewModel: "opus", roleModels: {},
      reasoningEffort: "medium", headroom: true, pinnedManagedKeyId: null, showOpenRouter: false, peerMessages: false,
    });
  });

  it("keeps a reasoning effort it was given, through a save of the rules", async () => {
    // The page loads every setting and posts every setting, so a field it
    // does not draw a control for - or draws and forgets to seed - goes back
    // as its default and silently overwrites what was there. Cheap to assert,
    // and the exact assertion above only proves the default case.
    await open({ reasoningEffort: "high" });
    await ui.type(ui.$("#s-style"), "terse");
    await ui.click(ui.$("#s-save"));

    expect(saved()!.body.reasoningEffort).toBe("high");
  });

  it("saves the headroom toggle off when it is unchecked", async () => {
    ui = await bootCockpit({
      rows: [row()],
      settings: { codingStyle: "", workflowRules: "", headroom: true },
      headroom: { installed: true, state: "up", url: "http://127.0.0.1:8787", port: 8787, reason: null },
    });
    await ui.click(ui.$("#open-settings"));
    await waitFor(() => ui.$("#s-style"), "the rules page");
    const box = ui.$<HTMLInputElement>("#s-headroom");
    await waitFor(() => box?.checked === true || null, "the checkbox");

    await ui.click(box);

    expect(saved()!.body.headroom).toBe(false);
  });

  it("saves the show-OpenRouter toggle on when it is checked (#141)", async () => {
    await open({ showOpenRouter: false });
    const box = ui.$<HTMLInputElement>("#s-open-router")!;
    expect(box.checked).toBe(false);

    await ui.click(box);

    expect(saved()!.body.showOpenRouter).toBe(true);
  });

  it("saves the other-machines toggle on when it is checked (#231)", async () => {
    await open();
    const box = ui.$<HTMLInputElement>("#s-peer-messages")!;
    expect(box.checked).toBe(false);
    await ui.click(box);
    expect(saved()!.body.peerMessages).toBe(true);
  });

  it("disables the headroom toggle when no proxy is installed", async () => {
    // The cockpit stub answers /api/headroom as not installed - the note has
    // to say so rather than offering a switch that does nothing.
    await open();
    await waitFor(
      () => ui.$("#s-headroom-note")?.textContent?.includes("not installed") || null,
      "the headroom note",
    );
    expect(ui.$<HTMLInputElement>("#s-headroom")!.disabled).toBe(true);
  });

  it("keeps what was saved when it is reopened", async () => {
    await open({ codingStyle: "terse", workflowRules: "" });
    await ui.click(ui.$("#s-close"));
    await ui.click(ui.$("#open-settings"));

    await waitFor(() => ui.$<HTMLTextAreaElement>("#s-style")?.value === "terse" || null, "the reload");
    expect(ui.$<HTMLTextAreaElement>("#s-style")!.value).toBe("terse");
  });
});

/**
 * Every other session is opened by a person looking at a dialog. The reviewer
 * is opened by a button on a report, so its model is chosen here or nowhere.
 */
describe("what each kind of work runs on", () => {
  const shown = (role: string) =>
    ui.$(`.s-role[data-role="${role}"] .s-role-model`)!.textContent;

  it("opens every role on the model that kind of work should use", async () => {
    // A researcher reading docs and a planner deciding what to build were
    // both opened on Opus, because Opus was the only default there was.
    await open();

    expect(shown("planner")).toBe("Opus 5.6");
    expect(shown("researcher")).toBe("Sonnet 5.6");
    expect(shown("reviewer")).toBe("Sonnet 5.6");
    expect(shown("implementer")).toBe("Sonnet 5.6");
    expect(shown("assessor")).toBe("Opus 5.6");
  });

  it("shows the developer's own answer where they have given one", async () => {
    await open({ roleModels: { researcher: "haiku" } });

    expect(shown("researcher")).toBe("Haiku 4.5");
  });

  it("marks the ones that have been changed, so the odd one out is a glance", async () => {
    await open({ roleModels: { researcher: "haiku" } });

    expect(ui.$('.s-role[data-role="researcher"] .s-role-model')!.dataset.chosen).toBe("true");
    expect(ui.$('.s-role[data-role="planner"] .s-role-model')!.dataset.chosen).toBe("false");
  });

  it("saves only what was changed, not a copy of the whole table", async () => {
    // A table copied into the file is a table that stops following the
    // built-in one the first time a model is renamed.
    await open({ roleModels: { researcher: "haiku", planner: "sonnet" } });
    await ui.click(ui.$('.s-role[data-role="planner"] .s-role-reset'));

    expect(saved()!.body.roleModels).toEqual({ researcher: "haiku" });
  });

  it("puts a role back to the built-in when it is reset", async () => {
    await open({ roleModels: { researcher: "haiku" } });

    await ui.click(ui.$('.s-role[data-role="researcher"] .s-role-reset'));

    expect(shown("researcher")).toBe("Sonnet 5.6");
  });

  it("offers no reset on a role nobody has touched", async () => {
    await open();

    expect(ui.$('.s-role[data-role="planner"] .s-role-reset')).toBeNull();
  });
});

describe("picking a model in Settings", () => {
  const shown = (role: string) =>
    ui.$(`.s-role[data-role="${role}"] .s-role-model`)!.textContent;

  it("opens the picker on the role that was clicked", async () => {
    await open();

    await ui.click(ui.$('.s-role[data-role="researcher"] .s-role-model'));

    await waitFor(() => ui.$("#s-role-dialog-search"), "the picker");
  });

  it("records the model that was picked", async () => {
    await open();
    await ui.click(ui.$('.s-role[data-role="researcher"] .s-role-model'));
    await waitFor(() => ui.$("#s-role-dialog-search"), "the picker");

    await ui.click(ui.$("#s-role-dialog .model-option[data-model='haiku']"));

    expect(shown("researcher")).toBe("Haiku 4.5");
  });

  it("saves it as soon as it is picked", async () => {
    await open();
    await ui.click(ui.$('.s-role[data-role="researcher"] .s-role-model'));
    await waitFor(() => ui.$("#s-role-dialog-search"), "the picker");
    await ui.click(ui.$("#s-role-dialog .model-option[data-model='haiku']"));

    expect(saved()!.body.roleModels).toEqual({ researcher: "haiku" });
  });

  it("says it is setting a standing default, not making a specialist", async () => {
    // The same modal serves three places. In Settings there is no specialist
    // for it to be "what this specialist will start on".
    await open();
    await ui.click(ui.$('.s-role[data-role="researcher"] .s-role-model'));
    await waitFor(() => ui.$("#s-role-dialog-search"), "the picker");

    expect(ui.$("#s-role-dialog-note")!.textContent).toContain("kind of work");
  });

  it("still draws with a daemon that has never heard of role models", async () => {
    // An older daemon sends no table at all. A settings page that will not
    // render is worse than one with nothing overridden in it.
    ui = await bootCockpit({
      rows: [row()],
      settings: { codingStyle: "", workflowRules: "", roleModels: undefined } as never,
    });
    await ui.click(ui.$("#open-settings"));
    await waitFor(() => ui.$("#s-roles"), "the rules page");

    expect(shown("researcher")).toBe("Sonnet 5.6");
  });

  it("changes only the role that was open", async () => {
    await open();
    await ui.click(ui.$('.s-role[data-role="reviewer"] .s-role-model'));
    await waitFor(() => ui.$("#s-role-dialog-search"), "the picker");
    await ui.click(ui.$("#s-role-dialog .model-option[data-model='opus']"));

    expect(shown("reviewer")).toBe("Opus 5.6");
    expect(shown("researcher")).toBe("Sonnet 5.6");
  });
});

describe("moving around the settings window", () => {
  const shownSection = () =>
    ui.$$(".settings-section").filter((el) => !el.hidden).map((el) => el.dataset.section);
  const go = (id: string) => ui.click(ui.$(`.settings-nav-item[data-section="${id}"]`));

  it("shows one section at a time, starting with house rules", async () => {
    await open();
    expect(shownSection()).toEqual(["rules"]);

    await go("models");

    expect(shownSection()).toEqual(["models"]);
    expect(ui.$('.settings-nav-item[aria-current="page"]')!.dataset.section).toBe("models");
  });

  it("has a page behind every name in the list", async () => {
    await open();
    expect(ui.$$(".settings-nav-item")).toHaveLength(6);
    for (const item of ui.$$(".settings-nav-item")) {
      await ui.click(item);
      expect(shownSection()).toEqual([item.dataset.section]);
    }
  });

  it("stays open when the model picker on top of it closes", async () => {
    await open();
    await go("models");
    await act(async () => {
      ui.$("#s-role-dialog")!.dispatchEvent(new Event("close"));
    });

    expect(ui.$<HTMLDialogElement>("#settings-dialog")!.open).toBe(true);
  });

  it("goes back to the list, which is all a phone shows at first", async () => {
    await open();
    const listing = () => ui.$("#settings-dialog")!.dataset.listing;
    expect(listing()).toBe("true");

    await go("models");
    expect(listing()).toBe("false");

    await ui.click(ui.$("#s-back"));
    expect(listing()).toBe("true");
  });
});

describe("what is saved, and when", () => {
  /** Answers `/api/settings` differently for as long as `work` runs. */
  const withSettingsReply = async (
    method: "GET" | "POST", reply: () => Response, work: () => Promise<unknown>,
  ) => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) =>
      String(url).includes("/api/settings") && (init?.method ?? "GET") === method
        ? reply()
        : real(url, init)) as typeof fetch;
    try { await work(); } finally { globalThis.fetch = real; }
  };

  it("offers Save only while the rules differ from what is saved", async () => {
    await open({ codingStyle: "terse" });
    expect(ui.$("#s-save")).toBeNull();

    await ui.type(ui.$("#s-style"), "chatty");
    expect(ui.$("#s-save")).not.toBeNull();

    await ui.click(ui.$("#s-discard"));
    expect(ui.$<HTMLTextAreaElement>("#s-style")!.value).toBe("terse");
    expect(ui.$("#s-save")).toBeNull();
  });

  it("does not send half-written rules along with a switch", async () => {
    await open({ codingStyle: "terse" });
    await ui.type(ui.$("#s-style"), "half a ru");
    await ui.click(ui.$("#s-peer-messages"));

    expect(saved()!.body).toMatchObject({ codingStyle: "terse", peerMessages: true });
    expect(ui.$<HTMLTextAreaElement>("#s-style")!.value).toBe("half a ru");
  });

  it("builds a second change on the first", async () => {
    await open();
    await ui.click(ui.$("#s-peer-messages"));
    await ui.click(ui.$("#s-open-router"));

    const all = ui.sent.filter((s) => s.url.endsWith("/api/settings"));
    expect(all.at(-1)!.body).toMatchObject({ peerMessages: true, showOpenRouter: true });
  });

  it("keeps unsaved rules when the window is closed", async () => {
    await open({ codingStyle: "terse" });
    await ui.type(ui.$("#s-style"), "a long thought");
    await ui.click(ui.$("#s-close"));
    await ui.click(ui.$("#open-settings"));

    await waitFor(() => ui.$("#s-save"), "the unsaved rules");
    expect(ui.$<HTMLTextAreaElement>("#s-style")!.value).toBe("a long thought");
  });

  it("puts a refused change back and says why", async () => {
    await open();
    await withSettingsReply("POST", () => new Response('{"error":"no room"}', { status: 400 }), async () => {
      await ui.click(ui.$("#s-peer-messages"));
      await waitFor(() => ui.$("#s-error"), "the refusal");
    });

    expect(ui.$("#s-error")!.textContent).toBe("no room");
    expect(ui.$<HTMLInputElement>("#s-peer-messages")!.checked).toBe(false);
  });

  it("cannot save over settings it failed to read", async () => {
    ui = await bootCockpit({ rows: [row()], settings: { codingStyle: "terse", workflowRules: "" } });
    await withSettingsReply("GET", () => new Response("{}", { status: 500 }), async () => {
      await ui.click(ui.$("#open-settings"));
      await waitFor(() => ui.$("#s-error"), "the failure");
    });

    expect(ui.$<HTMLTextAreaElement>("#s-style")!.disabled).toBe(true);
    expect(ui.$("#s-peer-messages")!.closest("fieldset")!.disabled).toBe(true);
  });
});
