/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "http://localhost/?token=t" }
 */
import { describe, it, expect, afterEach } from "vitest";
import type { Decision } from "../src/shared/types.js";
import { bootCockpit, row, type Cockpit, type Fixtures } from "./helpers/cockpit.js";
import { waitFor } from "./helpers/wait-for.js";

/** The home screen: what the stage shows with nobody on it. */

const plain: Decision = {
  kind: "decision", title: "Merge the retry fix?", summary: "One timer now.",
  options: [{ id: "ship", label: "Merge it" }, { id: "hold", label: "Hold it" }],
  questions: [], allowFreeText: true,
};
const intake: Decision = {
  kind: "intake", title: "Before I build", summary: "One question.", options: [], allowFreeText: true,
  questions: [{
    id: "ttl", ask: "How long?", stakes: "high", select: "one", allowFreeText: true,
    options: [{ id: "15m", label: "15 minutes" }],
  }],
};

const wants = (id: string, label: string, over = {}) =>
  row({ id, label, latestReportSeq: 1, answeredReportSeq: null, ...over });

let ui: Cockpit;
afterEach(() => { ui?.unmount(); history.pushState({}, "", "/?token=t"); });

const cards = () => ui.$$(".ask");
const answers = () => ui.sent.filter((s) => s.url.includes("/answer"));
const title = () => ui.$("#now .page-title")!.textContent;

async function boot(over: Partial<Fixtures> = {}): Promise<void> {
  ui = await bootCockpit({ rows: [wants("a", "retry"), wants("b", "payouts")], decision: plain, ...over });
  await waitFor(() => ui.$(".ask-head"), "the first card");
}

describe("where Bench opens", () => {
  it("says who needs you and opens the first, with its answers", async () => {
    await boot();

    expect(title()).toBe("2 specialists need you");
    expect(cards().map((card) => card.dataset.open)).toEqual(["true", "false"]);
    expect(cards()[0].querySelectorAll(".option")).toHaveLength(2);
    // Nobody is on the stage, so there is nobody to message.
    expect(ui.$("#composer")).toBeNull();
  });

  it("sends the picked answer to whoever asked, and opens the next", async () => {
    await boot();
    await ui.press("2");
    await ui.press("Enter");

    expect(answers()).toHaveLength(1);
    expect(answers()[0].url).toContain("/api/sessions/a/answer");
    expect(answers()[0].body.optionId).toBe("hold");

    await waitFor(() => (cards().length === 1 ? cards()[0] : null), "the first card to leave");
    expect(cards()[0].dataset.open).toBe("true");
    expect(cards()[0].textContent).toContain("payouts");
    expect(title()).toBe("1 specialist needs you");
    // Answered is working, before the roster has got round to saying so.
    expect(ui.$('.now-group[data-tone="busy"]')!.textContent).toContain("retry");
  });

  it("offers the report before the answers, and the answers once it is open", async () => {
    await boot({ unreadReports: true });
    expect(cards()[0].querySelector(".option")).toBeNull();
    await ui.press("1");
    expect(answers()).toHaveLength(0);

    await ui.press("Enter");
    expect(ui.$<HTMLDialogElement>("#artifact-dialog")!.hasAttribute("open")).toBe(true);
    expect(cards()[0].querySelectorAll(".option")).toHaveLength(2);

    await ui.click(ui.$("#artifact-close"));
    await ui.press("1");
    await ui.press("Enter");
    expect(answers()[0].body.optionId).toBe("ship");
  });

  it("keeps the open card open when somebody new lands above it", async () => {
    // Otherwise the number you were about to press answers someone else.
    await boot({ rows: [wants("b", "payouts")] });
    await ui.press("1");
    await ui.roster([wants("a", "retry"), wants("b", "payouts")]);
    await waitFor(() => (ui.$$(".ask-head").length === 2 ? true : null), "the new card");

    expect(cards().map((card) => card.dataset.open)).toEqual(["false", "true"]);
    await ui.press("Enter");
    expect(answers().map((a) => a.url)).toEqual([expect.stringContaining("/api/sessions/b/answer")]);
  });

  it("sends nothing on Enter until something is picked", async () => {
    await boot();
    await ui.press("Enter");
    expect(answers()).toHaveLength(0);
  });

  it("keeps the answer when the send fails, and says so", async () => {
    await boot({ answerFails: 500 });
    await ui.press("1");
    await ui.press("Enter");

    await waitFor(() => ui.$(".ask-error"), "the failure");
    expect(cards()).toHaveLength(2);
    expect(cards()[0].querySelector(".option")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("leaves the keys alone while an answer is being typed", async () => {
    await boot();
    await ui.pressIn(ui.$(".ask-text"), "1");
    expect(cards()[0].querySelector('[aria-pressed="true"]')).toBeNull();
  });

  it("hands a questionnaire to the page it needs", async () => {
    await boot({ decision: intake });
    expect(cards()[0].querySelector(".option")).toBeNull();

    await ui.click(cards()[0].querySelector(".ask-send"));
    expect(location.pathname).toBe("/s/a");
  });

  it("includes a hand-off held for you, which has no report to fetch", async () => {
    await boot({ rows: [row({ id: "h", label: "child", status: "awaiting_dispatch", pendingPrompt: "Check the totals" })] });
    expect(cards()[0].textContent).toContain("Check the totals");
  });

  it("says you are caught up, and still says who is broken", async () => {
    ui = await bootCockpit({ rows: [row({ id: "x", label: "worker", status: "crashed", detail: "turn failed" })] });
    expect(title()).toBe("You are all caught up");
    expect(ui.$('.now-group[data-tone="broken"]')!.textContent).toContain("turn failed");
  });
});

describe("the nav", () => {
  it("goes to the workstations and back, each with its own URL", async () => {
    await boot();
    await ui.click(ui.$("#nav-workstations"));
    expect(location.pathname).toBe("/workstations");
    expect(location.search).toBe("?token=t");
    expect(ui.$("#workstations")).not.toBeNull();
    expect(ui.$("#now")).toBeNull();

    await ui.click(ui.$("#nav-now"));
    expect(location.pathname).toBe("/");
    expect(ui.$("#now")).not.toBeNull();
  });

  it("lands on the workstations when that is the URL", async () => {
    history.pushState({}, "", "/workstations?token=t");
    ui = await bootCockpit({ rows: [row()] });
    expect(ui.$("#workstations")).not.toBeNull();
  });

  it("opens a specialist from the workstations page", async () => {
    history.pushState({}, "", "/workstations?token=t");
    ui = await bootCockpit({ rows: [row({ id: "a", label: "retry" })] });
    await ui.connect();
    await ui.click(ui.$(".station-rows button"));

    expect(location.pathname).toBe("/s/a");
    expect(ui.$("#workstations")).toBeNull();
  });
});
