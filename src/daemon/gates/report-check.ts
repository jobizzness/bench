/**
 * What Bench holds a report to, checked when a turn ends (the Stop hook in
 * hooks/bench-hook.ts). See plugin/skills/bench-report/SKILL.md, "The rules
 * for what they see": the part a developer actually reads is short, and says
 * what its references are.
 */

/** Words a developer reads before deciding. Everything else belongs in
 * <details>. */
export const VISIBLE_WORD_BUDGET = 200;
/** Bare references tolerated in the visible part before it reads as a log. */
export const BARE_REFERENCE_BUDGET = 3;

/** The part of a report the developer sees without opening anything: outside
 * <details>, outside the verified/unverified sections, as plain text. */
export function visibleText(html: string): string {
  return html
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<details\b[\s\S]*?<\/details>/gi, " ")
    .replace(/<section\b[^>]*data-bench="(?:verified|unverified)"[^>]*>[\s\S]*?<\/section>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * References a reader would have to remember or look up: ticket numbers,
 * commit hashes, file paths, design node ids. One counts as explained when a
 * word of plain description sits right before it ("the empty-state fix
 * (#1049)") - a bare one starts a sentence or sits in a list of them.
 */
export function bareReferences(text: string): string[] {
  const found: string[] = [];
  const patterns = [
    /(^|[\s(])(#\d{2,})/g,                          // #1049
    /(^|[\s(])([0-9a-f]{7,40})(?=[\s).,;:]|$)/g,   // commit hashes
    /(^|[\s(])((?:[\w.-]+\/)+[\w.-]+\.\w{1,5})/g, // src/foo/bar.ts
    /(^|[\s(])(\d{2,}:\d{2,})(?=[\s).,;:]|$)/g,    // Figma 10414:9285
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const ref = match[2];
      if (/^\d+$/.test(ref)) continue;          // plain numbers are fine
      if (/^[0-9a-f]+$/.test(ref) && !/[a-f]/.test(ref)) continue;
      const before = text.slice(Math.max(0, (match.index ?? 0) - 30), match.index ?? 0);
      const explained = match[1] === "(" && /[a-z]{3,}\s*$/i.test(before);
      if (!explained) found.push(ref);
    }
  }
  return found;
}

export interface ReportProblems { words: number; refs: string[]; problems: string[] }

export function checkReport(html: string): ReportProblems {
  const text = visibleText(html);
  const words = text === "" ? 0 : text.split(" ").length;
  const refs = bareReferences(text);
  const problems: string[] = [];
  if (!/data-bench="verdict"/.test(html)) {
    problems.push("It has no verdict: start with <p data-bench=\"verdict\"><strong>what happened</strong> and what you need.</p>");
  }
  if (words > VISIBLE_WORD_BUDGET) {
    problems.push(`The part the developer sees is ${words} words; keep it to ${VISIBLE_WORD_BUDGET}. Move the rest into <details>.`);
  }
  if (refs.length > BARE_REFERENCE_BUDGET) {
    problems.push(`It leans on ${refs.length} references the developer would have to look up (${refs.slice(0, 6).join(", ")}${refs.length > 6 ? ", ..." : ""}). Say what each one is, or move it into <details>.`);
  }
  return { words, refs, problems };
}

/**
 * The end-of-turn decision. Sends the agent back at most once per turn -
 * `alreadySentBack` is Claude's own stop_hook_active - so a report that still
 * misses never traps it in a loop.
 */
export function stopDecision(input: {
  edited: string[];
  reportHtml: string | null;
  dir: string;
  alreadySentBack: boolean;
}): { block: false } | { block: true; reason: string } {
  if (input.alreadySentBack) return { block: false };

  if (input.reportHtml === null) {
    if (input.edited.length === 0) return { block: false };
    const shown = input.edited.slice(0, 3).join(", ") + (input.edited.length > 3 ? ` and ${input.edited.length - 3} more` : "");
    return {
      block: true,
      reason: `[bench] You changed files this turn (${shown}) but wrote no report. `
        + `Write one now - report.html then decision.json in ${input.dir} - using the bench-report skill: `
        + "one verdict sentence, what it means for the developer in three bullets at most, details folded away, "
        + "and what you did not verify. Then end your turn.",
    };
  }

  const { problems } = checkReport(input.reportHtml);
  if (problems.length === 0) return { block: false };
  return {
    block: true,
    reason: `[bench] Your report in ${input.dir} is not ready for the developer to read:\n- ${problems.join("\n- ")}\n`
      + "Rewrite report.html (the bench-report skill has the shape), then end your turn.",
  };
}
