import { describe, it, expect } from "vitest";
import { evaluateCommit } from "../src/daemon/gates/commit-attribution.js";
import { buildDevinHooks, buildSettings } from "../src/daemon/gates/settings.js";

describe("evaluateCommit", () => {
  it("denies a Co-Authored-By trailer", () => {
    const r = evaluateCommit('git commit -m "fix thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>"');
    expect(r.deny).toBe(true);
  });

  it("denies a Generated with Claude Code footer", () => {
    const r = evaluateCommit('git commit -m "feat: x\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)"');
    expect(r.deny).toBe(true);
  });

  it("denies an Anthropic co-author trailer", () => {
    expect(evaluateCommit('git commit -m "x\n\nCo-authored-by: Anthropic"').deny).toBe(true);
  });

  it("allows an ordinary commit", () => {
    expect(evaluateCommit('git commit -m "fix: correct the port allocation"').deny).toBe(false);
  });

  it("allows a commit that merely mentions claude as subject matter", () => {
    // The rule bans attribution, not the word. This must not become a
    // keyword filter that blocks legitimate work on Claude-related files.
    expect(evaluateCommit('git commit -m "docs: document the CLAUDE.md precedence rule"').deny).toBe(false);
  });

  it("ignores commands that are not git commit", () => {
    expect(evaluateCommit('echo "Co-Authored-By: Claude"').deny).toBe(false);
  });

  it("gives a reason explaining what to do instead", () => {
    const r = evaluateCommit('git commit -m "x\n\nCo-Authored-By: Claude <noreply@anthropic.com>"');
    expect(r.reason).toMatch(/attribution/i);
  });
});

describe("buildSettings", () => {
  it("registers a PreToolUse Bash hook", () => {
    const settings = buildSettings({ hookCommand: "node /opt/bench/hook.js" }) as any;

    const pre = settings.hooks.PreToolUse;
    expect(pre[0].matcher).toBe("Bash");
    expect(pre[0].hooks[0].command).toContain("commit-attribution");
  });

  // It used to be the agent's call whether a turn earned a report, and most
  // finished work ended in a chat reply instead. A turn that changed files
  // now owes one, and the report is held to what a person reads - checked by
  // this hook (see tests/report-check.test.ts).
  it("registers the end-of-turn report check as a Stop hook", () => {
    const settings = buildSettings({ hookCommand: "node /opt/bench/hook.js" }) as any;
    expect(settings.hooks.Stop).toEqual([
      { hooks: [{ type: "command", command: "node /opt/bench/hook.js report-check", timeout: 15 }] },
    ]);
  });

  it("gives a specialist full control of its shell", () => {
    // Every entry on the allowlist this replaces was added because the list
    // had already blocked something the work needed - building a change,
    // looking at the UI, filing a finding, pushing a branch. Each gap was
    // found the same way: a specialist reporting it could not do its job.
    const settings = buildSettings({ hookCommand: "node /opt/bench/hook.js" }) as any;
    expect(settings.permissions.allow).toContain("Bash(*)");
    expect(settings.permissions.deny).toEqual([]);
  });

  it("still refuses an AI-attributed commit, which is a hook and not a permission", () => {
    // Hooks are evaluated regardless of what permissions allow, so the house
    // rule survives the shell being opened up.
    const settings = buildSettings({ hookCommand: "node /opt/bench/hook.js" }) as any;
    expect(settings.hooks.PreToolUse[0].matcher).toBe("Bash");
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain("commit-attribution");
  });

  it("serialises to JSON, since it is passed to --settings as a string", () => {
    const settings = buildSettings({ hookCommand: "node /opt/bench/hook.js" });
    expect(() => JSON.parse(JSON.stringify(settings))).not.toThrow();
  });
});

describe("buildDevinHooks", () => {
  it("registers the same commit-attribution gate on Devin's `exec` tool", () => {
    // Devin's hooks file is the hooks object itself, no wrapper key, and
    // its matcher is a regex on tool_name - the shell tool is `exec`, not
    // Claude's `Bash`.
    const hooks = buildDevinHooks({ hookCommand: "node /opt/bench/hook.js" }) as any;

    const pre = hooks.PreToolUse;
    expect(pre[0].matcher).toBe("exec");
    expect(pre[0].hooks[0].command).toBe("node /opt/bench/hook.js commit-attribution");
    expect(hooks.hooks).toBeUndefined();
  });
});
