import { describe, it, expect } from "vitest";
import { bareReferences, checkReport, stopDecision, visibleText } from "../src/daemon/gates/report-check.js";
import { buildSettings } from "../src/daemon/gates/settings.js";
import { isLoopbackOnlyPath } from "../src/daemon/loopback-only.js";

const verdict = `<p data-bench="verdict"><strong>Password reset links now work once.</strong> Nothing needs you.</p>`;
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

describe("what counts as what the developer sees", () => {
  it("leaves out <details>, the verified sections and styles", () => {
    const html = `${verdict}<details><summary>Details</summary>${words(500)}</details>`
      + `<section data-bench="unverified"><h2>Not verified</h2>${words(300)}</section><style>.x{}</style>`;
    expect(visibleText(html)).toBe("Password reset links now work once. Nothing needs you.");
    expect(checkReport(html).problems).toEqual([]);
  });
});

describe("a report held to what a person reads", () => {
  it("flags a visible part over 200 words", () => {
    expect(checkReport(`${verdict}<p>${words(250)}</p>`).problems.join()).toMatch(/is 2\d\d words; keep it to 200/);
  });

  it("flags one that leans on references nobody can follow", () => {
    // The shape of the real one: "#803 says ... #914 later added ... Figma 8 (10414:9285)".
    const html = `${verdict}<p>#803 says not-found fields get the red border. #914 later added the line because Figma 8 (10414:9285) draws it. See src/app/forms/PropertyType.tsx and a91f3c2.</p>`;
    const { refs, problems } = checkReport(html);
    expect(refs).toEqual(expect.arrayContaining(["#803", "#914", "10414:9285", "src/app/forms/PropertyType.tsx", "a91f3c2"]));
    expect(problems.join()).toMatch(/references the developer would have to look up/);
  });

  it("lets a reference through when it says what it is", () => {
    expect(bareReferences("Merged the empty-state fix (#1049) and the badge colours (#1050).")).toEqual([]);
  });

  it("asks for a verdict when there is none", () => {
    expect(checkReport("<p>Did some things.</p>").problems.join()).toMatch(/no verdict/);
  });
});

describe("the end-of-turn decision", () => {
  const dir = "/r/7";
  it("sends back a turn that changed files and wrote no report", () => {
    const d = stopDecision({ edited: ["/w/src/a.ts", "/w/src/b.ts"], reportHtml: null, dir, alreadySentBack: false });
    expect(d.block).toBe(true);
    expect(d.block && d.reason).toMatch(/changed files this turn \(\/w\/src\/a\.ts, \/w\/src\/b\.ts\) but wrote no report/);
  });

  it("lets a turn that changed nothing end with a plain reply", () => {
    expect(stopDecision({ edited: [], reportHtml: null, dir, alreadySentBack: false })).toEqual({ block: false });
  });

  it("sends back a report that is too long, with what to fix", () => {
    const d = stopDecision({ edited: [], reportHtml: `${verdict}<p>${words(300)}</p>`, dir, alreadySentBack: false });
    expect(d.block && d.reason).toMatch(/not ready for the developer to read/);
  });

  it("only ever sends an agent back once a turn", () => {
    expect(stopDecision({ edited: ["/w/a.ts"], reportHtml: null, dir, alreadySentBack: true })).toEqual({ block: false });
  });
});

describe("how it is wired", () => {
  it("runs as a Stop hook on every Claude tab", () => {
    const s = buildSettings({ hookCommand: "node /b/hook.js" }) as any;
    expect(s.hooks.Stop[0].hooks[0].command).toBe("node /b/hook.js report-check");
  });

  it("answers only this machine, never the web relay", () => {
    expect(isLoopbackOnlyPath("/api/sessions/abc/turn-check")).toBe(true);
    expect(isLoopbackOnlyPath("/api/sessions/abc/thread")).toBe(false);
  });
});
