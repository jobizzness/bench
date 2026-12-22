/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "http://localhost/?token=t" }
 */
import { describe, it, expect, afterEach } from "vitest";
import { bootCockpit, row, entry, type Cockpit } from "./helpers/cockpit.js";
import { waitFor } from "./helpers/wait-for.js";

/**
 * Picking a model, once the list stopped being four names.
 *
 * The picker used to draw all three hundred and sixty models it knew about,
 * as cards, in sixty headed blocks - so opening it to answer one question got
 * you a scrollbar with no bottom, and most of what it offered could not have
 * run a specialist even if you had picked it. These are the properties that
 * stop that coming back.
 */

function model(over: Partial<{
  id: string; name: string; vendor: string;
  contextLength: number | null; dollarsPerMillion: number | null;
}> = {}) {
  const id = over.id ?? "google/gemini-3.7-flash";
  // One knob for price in these fixtures, as there was when a row quoted one
  // number: the output price. The other three are derived from it so a row
  // still has something to draw in every column.
  const out = over.dollarsPerMillion === undefined ? 1.875 : over.dollarsPerMillion;
  return {
    id,
    name: over.name ?? "Google: Gemini 3.7 Flash",
    vendor: over.vendor ?? id.split("/")[0]!,
    contextLength: over.contextLength === undefined ? 1_048_576 : over.contextLength,
    price: out === null
      ? { fresh: null, cacheWrite: null, cacheRead: null, out: null }
      : { fresh: out / 5, cacheWrite: out / 4, cacheRead: out / 50, out },
  };
}

/** A catalogue big enough to be worth searching. */
function many(count: number) {
  return Array.from({ length: count }, (_, i) => model({
    id: `vendor${String(i).padStart(3, "0")}/model-${i}`,
    name: `Vendor${i}: Model ${i}`,
    dollarsPerMillion: i,
  }));
}

let ui: Cockpit;
afterEach(() => ui?.unmount());

/** Open the composer's picker on a specialist that exists. */
async function openPicker(fixtures: Parameters<typeof bootCockpit>[0]) {
  ui = await bootCockpit(fixtures);
  // The composer belongs to whichever specialist is selected, so there has to
  // be one before there is a model button to press.
  await ui.open("auth");
  await ui.click(ui.$("#composer-model"));
  await waitFor(() => ui.$("#model-dialog-search") !== null);
  return ui;
}

const one = { rows: [row({ model: "opus" })], entries: [entry()] };

/** The setting on - the OpenRouter catalogue and the auto-routers behave as
 * they did before this setting existed (#141). Most of these tests are
 * about that catalogue, not about the setting itself, so they opt back into
 * it rather than assert against the new default. Anthropic needs no such
 * opt-in: it is never hidden. */
const catalogueOn = { showOpenRouter: true, codingStyle: "", workflowRules: "" };

/** The Devin house on (#166). Off by default, so every test about Devin's
 * own rows has to opt into it the way the catalogue's tests opt into theirs -
 * and the tests just below this describe assert the default. */
const devinOn = { showDevin: true, codingStyle: "", workflowRules: "" };

describe("the model picker", () => {
  it("draws a bounded number of models, however many there are", async () => {
    // The property that matters is that the list has a floor. Three hundred
    // rows in a modal is not a list anybody reads; it is a wall you close.
    await openPicker({ ...one, settings: catalogueOn, routerKey: { present: true, hint: "…4f2a" }, models: many(300) });
    const drawn = ui.$$("#model-dialog .model-row").length;
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThanOrEqual(40);
  });

  it("says how many it is not showing rather than stopping silently", async () => {
    // A list that stops at forty without saying so reads as a list of forty.
    await openPicker({ ...one, settings: catalogueOn, routerKey: { present: true, hint: "…4f2a" }, models: many(300) });
    expect(ui.$("#model-dialog-more")!.textContent).toContain("300");
  });

  it("puts what was typed for at the top, not merely somewhere in the list", async () => {
    // A substring filter answers "gpt" with whatever happened to be listed
    // first. The answer to "gpt" is GPT.
    await openPicker({
      ...one,
      settings: catalogueOn,
      routerKey: { present: true, hint: "…4f2a" },
      models: [
        model({ id: "meta-llama/llama-4-gpt-compat", name: "Meta: Llama 4 GPT-compat" }),
        model({ id: "openai/gpt-5.6-luna", name: "OpenAI: GPT-5.6 Luna" }),
      ],
    });
    await ui.type(ui.$("#model-dialog-search"), "gpt");
    expect(ui.$$("#model-dialog .model-row")[0]!.getAttribute("data-model")).toBe("openai/gpt-5.6-luna");
  });

  it("finds a model by a word in the middle of its name", async () => {
    // "flash" is how people look for Gemini Flash. Matching only the start of
    // the id would miss it.
    await openPicker({
      ...one,
      settings: catalogueOn,
      routerKey: { present: true, hint: "…4f2a" },
      models: [model(), model({ id: "openai/gpt-5.6-luna", name: "OpenAI: GPT-5.6 Luna" })],
    });
    await ui.type(ui.$("#model-dialog-search"), "flash");
    expect(ui.$$("#model-dialog .model-row").map((r) => r.getAttribute("data-model")))
      .toEqual(["google/gemini-3.7-flash"]);
  });

  it("takes arrows and Enter, so a search never needs the mouse", async () => {
    // Type three letters, press Enter. With hundreds of models that has to be
    // the whole interaction - and the caret has to stay in the search box, or
    // the query is lost on the way to the row.
    await openPicker({
      ...one,
      settings: catalogueOn,
      routerKey: { present: true, hint: "…4f2a" },
      models: [model(), model({ id: "google/gemini-3.6-flash", name: "Google: Gemini 3.6 Flash" })],
    });
    const search = ui.$<HTMLInputElement>("#model-dialog-search")!;
    // "gemini" matches none of Anthropic's own rows, and Devin's house is
    // hidden by default (#166), so the nav list is just these two - the
    // query is typed for that reason as much as to narrow the catalogue.
    await ui.type(search, "gemini");
    // Read off the list rather than assumed: two presses lands on the second
    // row, whichever way the two happen to sort.
    const second = ui.$$("#model-dialog .model-row")[1]!.getAttribute("data-model");

    await ui.pressIn(search, "ArrowDown");
    await ui.pressIn(search, "ArrowDown");
    expect(ui.$("#model-dialog .model-row[data-active='true']")!.getAttribute("data-model"))
      .toBe(second);

    await ui.pressIn(search, "Enter");
    const posted = ui.sent.find((s) => s.url.includes("/model"));
    expect(posted!.body).toEqual({ model: second });
  });

  it("puts the caret in the search box, because searching is what it is for", async () => {
    // showModal() takes focus itself and gives it to the first focusable
    // thing in the dialog, which is Opus - so this has to be asked for, and
    // `autoFocus` alone does not survive it.
    await openPicker({ ...one, routerKey: { present: true, hint: "…4f2a" }, models: many(50) });
    expect(document.activeElement).toBe(ui.$("#model-dialog-search"));
  });

  it("shows what a model costs, because it is the developer's own money", async () => {
    // These turns are billed to their OpenRouter account rather than to a
    // subscription already paid for, and the spread across the catalogue is
    // two orders of magnitude. What the row says is the cost of a turn; the
    // three catalogue rates behind it are on the row's tooltip, which is
    // where a reference figure belongs when it is not what is being decided.
    await openPicker({
      ...one,
      settings: catalogueOn,
      routerKey: { present: true, hint: "…4f2a" },
      models: [model({ dollarsPerMillion: 1.875 })],
    });

    expect(ui.$("#model-dialog .model-row .model-turn")!.textContent).toMatch(/¢|\$/);
    expect(ui.$("#model-dialog .model-row")!.getAttribute("title"))
      .toBe("Per million tokens: $0.38 fresh input, $0.04 cached, $1.88 output.");
  });

  it("says nothing about a price that is not per-token", async () => {
    // The catalogue quotes a sentinel for models priced per request. Drawing
    // one as a figure would be inventing it, and drawing it as free would be
    // worse - it would sort to the top of the cheapest-first list.
    await openPicker({
      ...one,
      settings: catalogueOn,
      routerKey: { present: true, hint: "…4f2a" },
      models: [model({ id: "mystery/per-request", name: "Priced Per Request", dollarsPerMillion: null })],
    });
    expect(ui.$("#model-dialog .model-row")!.getAttribute("title"))
      .toBe("This one is not priced per token.");
    expect(ui.$("#model-dialog .model-row .model-turn")!.textContent).toBe("not quoted");
  });

  it("names the model without repeating the vendor a third time", async () => {
    // The vendor is already the heading the row sits under and already the
    // front of the id. Saying it again is what pushed rows onto two lines.
    await openPicker({
      ...one,
      settings: catalogueOn,
      routerKey: { present: true, hint: "…4f2a" },
      models: [model()],
    });
    expect(ui.$("#model-dialog .model-row b")!.textContent).toBe("Gemini 3.7 Flash");
  });

  it("keeps the model it is already on in the list, wherever it ranks", async () => {
    // A picker that cannot show what you would be changing from is asking you
    // to remember it.
    const current = model({ id: "vendor299/model-299", name: "Vendor299: Model 299" });
    await openPicker({
      rows: [row({ model: "vendor299/model-299" })],
      entries: [entry()],
      settings: catalogueOn,
      routerKey: { present: true, hint: "…4f2a" },
      models: [...many(300), current],
    });
    expect(ui.$$("#model-dialog .model-row").map((r) => r.getAttribute("data-model")))
      .toContain("vendor299/model-299");
  });

  it("offers a way to add a key rather than only naming one", async () => {
    // The old note pointed at Settings and stopped there, which left the
    // developer inside a modal reading about something they could not go do.
    await openPicker({ ...one, settings: catalogueOn, models: [model()] });
    expect(ui.$("#model-dialog-need-key")).not.toBe(null);

    await ui.click(ui.$("#model-dialog-need-key"));
    await waitFor(() => ui.$<HTMLDialogElement>("#settings-dialog")?.open === true);
    expect(ui.$<HTMLDialogElement>("#model-dialog")!.open).toBe(false);
  });

  it("does not offer to add a key that is already there", async () => {
    await openPicker({ ...one, settings: catalogueOn, routerKey: { present: true, hint: "…4f2a" }, models: [model()] });
    expect(ui.$("#model-dialog-need-key")).toBe(null);
  });

  it("will not let a model be picked while there is no key to reach it", async () => {
    await openPicker({ ...one, settings: catalogueOn, models: [model()] });
    expect(ui.$<HTMLButtonElement>("#model-dialog .model-row")!.disabled).toBe(true);
  });

  it("still opens on Anthropic's four when OpenRouter will not answer", async () => {
    // Those go straight to Anthropic on the machine's own login, so a picker
    // that refused to open would be refusing over something that does not
    // affect them. No setting needed - Anthropic is never behind one (#141).
    await openPicker({ ...one, models: "unreachable" });
    expect(ui.$$("#model-dialog [data-house='anthropic'] .model-option").length).toBe(4);
    expect(ui.$("#model-dialog-error")!.textContent).toContain("Anthropic's models still work");
  });

  it("shows Devin under its own heading, not folded under a vendor", async () => {
    // Devin has no vendor prefix and is not in the OpenRouter catalogue.
    // It must appear in a dedicated section, not inside the catalogue list.
    await openPicker({ ...one, settings: devinOn, models: [] });
    const section = ui.$("#model-dialog [data-house='devin']");
    expect(section).not.toBe(null);
    const button = section!.querySelector("[data-model='devin']");
    expect(button).not.toBe(null);
    // Devin needs no OpenRouter key — it must be enabled regardless of key state.
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it("can pick Devin's account default without an OpenRouter key", async () => {
    // Devin is a local runtime. Picking it must not require any key.
    await openPicker({ ...one, settings: devinOn, models: [] });
    await ui.click(ui.$("#model-dialog [data-model='devin']"));
    const posted = ui.sent.find((s) => s.url.includes("/model"));
    expect(posted!.body).toEqual({ model: "devin" });
  });

  it("offers Devin's own families, from the machine rather than a hardcoded list (#114)", async () => {
    await openPicker({
      ...one,
      settings: devinOn,
      models: [],
      devinFamilies: [{ id: "adaptive", label: "Adaptive" }, { id: "opus", label: "Opus" }],
    });
    const section = ui.$("#model-dialog [data-house='devin']")!;
    expect(section.querySelector("[data-model='devin:adaptive']")).not.toBe(null);
    expect(section.querySelector("[data-model='devin:opus']")).not.toBe(null);
    // Still offered alongside the families, not replaced by them.
    expect(section.querySelector("[data-model='devin']")).not.toBe(null);
  });

  it("finds a Devin family by its alias, not only its slug", async () => {
    // `devin --model opus` names a family by alias, so a search that only
    // looked at slugs and labels would hide it.
    await openPicker({
      ...one,
      settings: devinOn,
      models: [],
      devinFamilies: [
        { id: "claude-opus-5", label: "Claude Opus 5", aliases: ["opus"] },
        { id: "swe-2", label: "SWE-2" },
      ],
    });
    await ui.type(ui.$("#model-dialog-search"), "opus");
    const section = ui.$("#model-dialog [data-house='devin']")!;
    expect(section.querySelector("[data-model='devin:claude-opus-5']")).not.toBe(null);
    expect(section.querySelector("[data-model='devin:swe-2']")).toBe(null);
  });

  it("marks the family a specialist is already on as current", async () => {
    await openPicker({
      rows: [row({ model: "devin:adaptive" })],
      entries: [entry()],
      settings: devinOn,
      models: [],
      devinFamilies: [{ id: "adaptive", label: "Adaptive" }, { id: "opus", label: "Opus" }],
    });
    const current = ui.$("#model-dialog [data-model='devin:adaptive']")!;
    expect(current.getAttribute("data-current")).toBe("true");
    expect(ui.$("#model-dialog [data-model='devin:opus']")!.getAttribute("data-current")).toBe("false");
    expect(ui.$("#model-dialog [data-model='devin']")!.getAttribute("data-current")).toBe("false");
  });

  it("can pick a Devin family, needing no OpenRouter key either", async () => {
    await openPicker({
      ...one,
      settings: devinOn,
      models: [],
      devinFamilies: [{ id: "adaptive", label: "Adaptive" }],
    });
    await ui.click(ui.$("#model-dialog [data-model='devin:adaptive']"));
    const posted = ui.sent.find((s) => s.url.includes("/model"));
    expect(posted!.body).toEqual({ model: "devin:adaptive" });
  });

  it("says the account default still works when Devin's own list could not be read", async () => {
    // devin models list has been observed refusing intermittently (#114) -
    // the picker still has to open, on the one thing that needs nothing
    // from that list.
    await openPicker({ ...one, settings: devinOn, models: [] });
    const note = ui.$("#model-dialog [data-house-note='devin']")!;
    expect(note.textContent).toContain("account default still works");
  });
});

describe("the Antigravity house", () => {
  it("shows Antigravity under its own heading", async () => {
    await openPicker({ ...one, models: [] });
    const section = ui.$("#model-dialog [data-house='antigravity']");
    expect(section).not.toBe(null);
    const button = section!.querySelector("[data-model='agy']");
    expect(button).not.toBe(null);
    // Antigravity needs no OpenRouter key — it must be enabled regardless of key state
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it("can pick Antigravity default without an OpenRouter key", async () => {
    await openPicker({ ...one, models: [] });
    await ui.click(ui.$("#model-dialog [data-model='agy']"));
    const posted = ui.sent.find((s) => s.url.includes("/model"));
    expect(posted!.body).toEqual({ model: "agy" });
  });

  it("offers Antigravity's own models from the machine", async () => {
    await openPicker({
      ...one,
      models: [],
      antigravityModels: [
        { id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)" },
        { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
      ],
    });
    const section = ui.$("#model-dialog [data-house='antigravity']")!;
    expect(section.querySelector("[data-model='agy:gemini-3.8-flash-high']")).not.toBe(null);
    expect(section.querySelector("[data-model='agy:claude-opus-5-5-high']")).not.toBe(null);
    expect(section.querySelector("[data-model='agy']")).not.toBe(null);
  });

  it("marks the model a specialist is already on as current", async () => {
    await openPicker({
      rows: [row({ model: "agy:gemini-3.8-flash-high" })],
      entries: [entry()],
      models: [],
      antigravityModels: [
        { id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)" },
        { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
      ],
    });
    const current = ui.$("#model-dialog [data-model='agy:gemini-3.8-flash-high']")!;
    expect(current.getAttribute("data-current")).toBe("true");
    expect(ui.$("#model-dialog [data-model='agy:claude-opus-5-5-high']")!.getAttribute("data-current")).toBe("false");
    expect(ui.$("#model-dialog [data-model='agy']")!.getAttribute("data-current")).toBe("false");
  });

  it("can pick an Antigravity namespaced model", async () => {
    await openPicker({
      ...one,
      models: [],
      antigravityModels: [{ id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)" }],
    });
    await ui.click(ui.$("#model-dialog [data-model='agy:gemini-3.8-flash-high']"));
    const posted = ui.sent.find((s) => s.url.includes("/model"));
    expect(posted!.body).toEqual({ model: "agy:gemini-3.8-flash-high" });
  });

  it("says the default model still works when Antigravity's own list could not be read", async () => {
    await openPicker({ ...one, models: [], antigravityModels: [] });
    const note = ui.$("#model-dialog [data-house-note='antigravity']")!;
    expect(note.textContent).toContain("default model still works");
  });

  it("keeps an Antigravity specialist in sight in current-model fallback when model list cannot be read (#168)", async () => {
    // When agy models fails or returns empty, a specialist on agy:<id> must not lose sight of its model
    await openPicker({
      rows: [row({ model: "agy:gemini-3.8-flash-high" })],
      entries: [entry()],
      models: [],
      antigravityModels: [],
    });
    const section = ui.$("#model-dialog [data-house='current']");
    expect(section).not.toBe(null);
    const button = section!.querySelector("[data-model='agy:gemini-3.8-flash-high']");
    expect(button).not.toBe(null);
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(ui.$("#model-dialog [data-house-note='current']")!.textContent).toContain("Antigravity's model list could not be read");
  });

  it("does not show fallback when the model list includes the current Antigravity model", async () => {
    await openPicker({
      rows: [row({ model: "agy:gemini-3.8-flash-high" })],
      entries: [entry()],
      models: [],
      antigravityModels: [{ id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)" }],
    });
    expect(ui.$("#model-dialog [data-house='current']")).toBe(null);
    expect(ui.$("#model-dialog [data-house='antigravity'] [data-model='agy:gemini-3.8-flash-high']")!.getAttribute("data-current")).toBe("true");
  });

  it("does not show fallback for the default Antigravity model even if model list is empty", async () => {
    await openPicker({
      rows: [row({ model: "agy" })],
      entries: [entry()],
      models: [],
      antigravityModels: [],
    });
    expect(ui.$("#model-dialog [data-house='current']")).toBe(null);
    expect(ui.$("#model-dialog [data-house='antigravity'] [data-model='agy']")!.getAttribute("data-current")).toBe("true");
  });

  it("navigates into Antigravity models with keyboard arrows", async () => {
    await openPicker({
      ...one,
      models: [],
      antigravityModels: [{ id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)" }],
    });
    const search = ui.$<HTMLInputElement>("#model-dialog-search")!;
    // Anthropic has 4 models (0..3). 5th ArrowDown reaches Antigravity default (4), 6th reaches agy:gemini-3.8-flash-high (5)
    for (let i = 0; i < 5; i++) {
      await ui.pressIn(search, "ArrowDown");
    }
    const defaultActive = ui.$("#model-dialog .model-option[data-active='true']")!;
    expect(defaultActive.getAttribute("data-model")).toBe("agy");
    expect(defaultActive.closest("[data-house]")!.getAttribute("data-house")).toBe("antigravity");

    await ui.pressIn(search, "ArrowDown");
    const namedActive = ui.$("#model-dialog .model-option[data-active='true']")!;
    expect(namedActive.getAttribute("data-model")).toBe("agy:gemini-3.8-flash-high");
    expect(namedActive.closest("[data-house]")!.getAttribute("data-house")).toBe("antigravity");
  });
});

/**
 * Devin behind its own setting, off by default (#166).
 *
 * It had the first house when it was what this bench ran on (#141). The
 * runtime is untouched - these are about what the picker offers, and about
 * the one specialist that must not be stranded by the change.
 */
describe("the Devin house, behind a setting (#166)", () => {
  it("is not in the picker by default", async () => {
    await openPicker({ ...one, models: [], devinFamilies: [{ id: "adaptive", label: "Adaptive" }] });
    expect(ui.$("#model-dialog [data-house='devin']")).toBe(null);
    expect(ui.$("#model-dialog [data-model='devin']")).toBe(null);
    expect(ui.$("#model-dialog [data-model='devin:adaptive']")).toBe(null);
    // Anthropic is the first house with Devin hidden, not a gap above it.
    expect(ui.$$("#model-dialog .model-house")[0]!.getAttribute("data-house")).toBe("anthropic");
  });

  it("does not ask the machine for Devin's models when it is hidden", async () => {
    // The daemon answers this by shelling out to `devin models list`, which
    // has been seen both refusing (#133) and hanging (#131). A hidden house
    // has nothing to show for it, so the ordinary open must not pay for it.
    await openPicker({ ...one, models: [] });
    expect(ui.fetched.some((url) => url.includes("/api/devin/models"))).toBe(false);
  });

  it("asks for them once the setting is on", async () => {
    await openPicker({ ...one, settings: devinOn, models: [] });
    await waitFor(() => ui.fetched.some((url) => url.includes("/api/devin/models")));
  });

  it("keeps a specialist already on Devin in sight of what it is on", async () => {
    // The same promise the hidden catalogue has always made: a setting may
    // stop a model being offered, but never stop it being readable from the
    // picker of the specialist running it.
    await openPicker({ rows: [row({ model: "devin:adaptive" })], entries: [entry()], models: [] });
    const section = ui.$("#model-dialog [data-house='current']")!;
    expect(section).not.toBe(null);
    expect(section.querySelector("[data-model='devin:adaptive']")).not.toBe(null);
    expect(ui.$("#model-dialog [data-house-note='current']")!.textContent).toContain("Devin");
  });

  it("lets that specialist stay where it is from the row it is shown in", async () => {
    await openPicker({ rows: [row({ model: "devin" })], entries: [entry()], models: [] });
    const button = ui.$<HTMLButtonElement>("#model-dialog [data-house='current'] [data-model='devin']")!;
    expect(button.disabled).toBe(false);
  });

  it("starts the arrows on Anthropic's first row, not on a row nobody can see", async () => {
    // The nav list used to begin with Devin's account default unconditionally.
    // Leaving it there with the house hidden would spend the first ArrowDown
    // on nothing and point Enter at a hidden model.
    await openPicker({ ...one, models: [] });
    const search = ui.$<HTMLInputElement>("#model-dialog-search")!;
    await ui.pressIn(search, "ArrowDown");
    const active = ui.$("#model-dialog .model-option[data-active='true']")!;
    expect(active.getAttribute("data-model")).toBe("opus");
    expect(active.closest("[data-house]")!.getAttribute("data-house")).toBe("anthropic");
  });
});

/**
 * Every house but Anthropic's behind a setting, tap-outside to close
 * (#141).
 */
describe("closing the picker from the backdrop", () => {
  it("closes on the backdrop but not on a click inside the dialog", async () => {
    // `event.target === dialog` fires both for a genuine backdrop tap and
    // for a click that lands on the margin strip between two of `.sheet`'s
    // own flex children - `.sheet` has no padding, but its children carry
    // their own margins, so every gap between them is dialog background
    // under the pointer too. `getBoundingClientRect` is what tells the two
    // apart; jsdom lays nothing out, so the rect is stubbed here, matching
    // the shape a real `.sheet` reports (#141).
    await openPicker({ ...one, models: [] });
    const dialog = ui.$<HTMLDialogElement>("#model-dialog")!;
    dialog.getBoundingClientRect = () => ({ left: 370, top: 135.8, right: 910, bottom: 764.3 }) as DOMRect;

    // A click on a child - the ordinary case, proven regardless of the rect.
    await ui.click(ui.$("#model-dialog h2"));
    expect(dialog.open).toBe(true);

    // A click that reports the dialog itself as its target, but inside the
    // rect - the gap between two children, not the backdrop.
    await ui.run(() => {
      dialog.dispatchEvent(new MouseEvent("click", { clientX: 640, clientY: 150, bubbles: true }));
    });
    expect(dialog.open).toBe(true);

    // Outside the rect entirely - the genuine backdrop.
    await ui.run(() => {
      dialog.dispatchEvent(new MouseEvent("click", { clientX: 10, clientY: 10, bubbles: true }));
    });
    expect(dialog.open).toBe(false);
  });
});

describe("the OpenRouter catalogue, behind a setting", () => {
  it("shows Anthropic and thinking effort with the setting off, and hides the rest", async () => {
    // Corrected from the first version of #141: Anthropic stands on its own
    // subscription and is never behind this setting, only OpenRouter is.
    // Devin was alongside it here until it went behind its own (#166).
    await openPicker({ ...one, routerKey: { present: true, hint: "…4f2a" }, models: [model()] });

    expect(ui.$("#model-dialog [data-house='anthropic']")).not.toBe(null);
    expect(ui.$("#model-dialog [data-house='thinking-effort']")).not.toBe(null);
    expect(ui.$("#model-dialog [data-house='auto']")).toBe(null);
    expect(ui.$("#model-dialog-router")).toBe(null);
    expect(ui.$("#model-dialog-need-key")).toBe(null);
    expect(ui.$("#model-dialog-cheapest")).toBe(null);
  });

  it("restores the catalogue and the auto-routers once the setting is turned on", async () => {
    await openPicker({ ...one, settings: catalogueOn, routerKey: { present: true, hint: "…4f2a" }, models: [model()] });

    expect(ui.$("#model-dialog-router")).not.toBe(null);
    expect(ui.$("#model-dialog-cheapest")).not.toBe(null);
  });

  it("shows a current Anthropic model in its own house, needing no fallback", async () => {
    // Anthropic is never hidden, so a specialist running one of its four
    // never needs the current-model fallback the catalogue's models do.
    await openPicker({ rows: [row({ model: "opus" })], entries: [entry()], models: [] });

    const button = ui.$<HTMLButtonElement>("#model-dialog [data-house='anthropic'] [data-model='opus']");
    expect(button).not.toBe(null);
    expect(button!.disabled).toBe(false);
    expect(ui.$("#model-dialog [data-house='current']")).toBe(null);
  });

  it("keeps a current OpenRouter model visible and selectable when the setting is off", async () => {
    // Whatever the setting says, the model a specialist is already on must
    // not become unswitchable because the catalogue is hidden.
    const current = model({ id: "vendor299/model-299", name: "Vendor299: Model 299" });
    await openPicker({
      rows: [row({ model: "vendor299/model-299" })],
      entries: [entry()],
      models: [current],
    });

    expect(ui.$("#model-dialog-router")).toBe(null);
    const button = ui.$<HTMLButtonElement>("#model-dialog [data-house='current'] [data-model='vendor299/model-299']");
    expect(button).not.toBe(null);
    expect(button!.disabled).toBe(false);
  });

  it("says nothing extra about the current model once the catalogue is shown", async () => {
    const current = model({ id: "vendor299/model-299", name: "Vendor299: Model 299" });
    await openPicker({
      rows: [row({ model: "vendor299/model-299" })],
      entries: [entry()],
      settings: catalogueOn,
      routerKey: { present: true, hint: "…4f2a" },
      models: [current],
    });
    expect(ui.$("#model-dialog [data-house='current']")).toBe(null);
  });

  it("narrows Devin's families and Anthropic's aliases by the same query (#141)", async () => {
    await openPicker({
      ...one,
      settings: devinOn,
      models: [],
      devinFamilies: [{ id: "adaptive", label: "Adaptive" }, { id: "opus-devin", label: "Devin Opus" }],
    });

    await ui.type(ui.$("#model-dialog-search"), "adaptive");

    const devin = ui.$("#model-dialog [data-house='devin']")!;
    expect(devin.querySelector("[data-model='devin:adaptive']")).not.toBe(null);
    expect(devin.querySelector("[data-model='devin:opus-devin']")).toBe(null);
    // The account default is exempt from the query - it needs nothing from it.
    expect(devin.querySelector("[data-model='devin']")).not.toBe(null);

    // "adaptive" matches none of Anthropic's four aliases or labels.
    expect(ui.$("#model-dialog [data-house='anthropic'] .model-option")).toBe(null);
  });

  it("reaches a Devin family with only the keyboard - arrows walk into Devin's own rows too", async () => {
    await openPicker({
      ...one,
      settings: devinOn,
      models: [],
      devinFamilies: [{ id: "adaptive", label: "Adaptive" }],
    });
    const search = ui.$<HTMLInputElement>("#model-dialog-search")!;

    // Nav slot zero is the account default; one more press reaches the family.
    await ui.pressIn(search, "ArrowDown");
    await ui.pressIn(search, "ArrowDown");
    await ui.pressIn(search, "Enter");

    const posted = ui.sent.find((s) => s.url.includes("/model"));
    expect(posted!.body).toEqual({ model: "devin:adaptive" });
  });
});
