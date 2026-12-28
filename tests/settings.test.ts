import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSettings, writeSettings } from "../src/daemon/settings.js";
import { houseRules, NO_SETTINGS } from "../src/shared/settings.js";
import { DEFAULT_MODEL } from "../src/shared/models.js";

const home = () => mkdtemp(join(tmpdir(), "bench-settings-"));

describe("what is on disk", () => {
  it("comes back as it was saved", async () => {
    const dir = await home();
    await writeSettings(dir, { codingStyle: "comments say why", workflowRules: "run the tests" });

    expect(await readSettings(dir)).toEqual({
      codingStyle: "comments say why",
      workflowRules: "run the tests",
      reviewModel: "opus",
      roleModels: {},
      reasoningEffort: "medium",
      headroom: true,
      pinnedManagedKeyId: null,
      showOpenRouter: false,
      peerMessages: false,
    });
  });

  it("reads nothing set when nothing has been saved", async () => {
    expect(await readSettings(await home())).toEqual(NO_SETTINGS);
  });

  it("reads nothing set rather than throwing on a broken file", async () => {
    // The cockpit has to open whatever is on disk. A settings page that
    // cannot render is worse than one that has forgotten your rules.
    const dir = await home();
    await writeFile(join(dir, "settings.json"), "{ not json");

    expect(await readSettings(dir)).toEqual(NO_SETTINGS);
  });

  it("fills in a field the file does not have", async () => {
    const dir = await home();
    await writeFile(join(dir, "settings.json"), JSON.stringify({ codingStyle: "terse" }));

    expect(await readSettings(dir)).toEqual({
      codingStyle: "terse", workflowRules: "", reviewModel: "opus", roleModels: {},
      reasoningEffort: "medium", headroom: true, pinnedManagedKeyId: null, showOpenRouter: false, peerMessages: false,
    });
  });

  it("refuses half a set rather than erasing the half it was not sent", async () => {
    // An unparseable request body reaches the route as {}. Filling in the
    // blanks there would wipe rules nobody touched.
    const dir = await home();
    await writeSettings(dir, { codingStyle: "terse", workflowRules: "verify first" });

    await expect(writeSettings(dir, { codingStyle: "terse" })).rejects.toThrow();
    await expect(writeSettings(dir, {})).rejects.toThrow();
    expect((await readSettings(dir)).workflowRules).toBe("verify first");
  });

  it("refuses rules too long to send with every turn", async () => {
    // They ride the framing of every turn of every specialist, so length is
    // a running cost, not a one-off one.
    await expect(writeSettings(await home(), { codingStyle: "x".repeat(4001) })).rejects.toThrow();
  });

  it("writes something a person can read and edit by hand", async () => {
    const dir = await home();
    await writeSettings(dir, { codingStyle: "terse", workflowRules: "" });

    expect(await readFile(join(dir, "settings.json"), "utf8")).toContain("\n  \"codingStyle\"");
  });
});

describe("what the specialist is told", () => {
  it("says nothing at all when nothing is set", async () => {
    // Not "no rules apply" - nothing. An empty settings page must not cost a
    // line of every prompt.
    expect(houseRules(NO_SETTINGS)).toBe("");
    expect(houseRules({ codingStyle: "   ", workflowRules: "\n" })).toBe("");
  });

  it("leaves out the half you did not fill in", async () => {
    const only = houseRules({ codingStyle: "comments say why", workflowRules: "" });

    expect(only).toContain("Coding style:\ncomments say why");
    expect(only).not.toContain("Workflow:");
  });

  it("marks them as standing instructions, not the task", async () => {
    // A specialist that reads its house rules as this turn's brief will go and
    // do them.
    const both = houseRules({ codingStyle: "terse", workflowRules: "run the tests" });

    expect(both).toContain("standing");
    expect(both).toContain("not the task itself");
    expect(both.indexOf("Coding style:")).toBeLessThan(both.indexOf("Workflow:"));
  });
});

describe("which model reviews", () => {
  it("keeps the one that was chosen", async () => {
    const dir = await home();
    await writeSettings(dir, { codingStyle: "", workflowRules: "", reviewModel: "haiku" });

    expect((await readSettings(dir)).reviewModel).toBe("haiku");
  });

  it("refuses a model this bench does not offer", async () => {
    // The alias goes to the CLI unaltered. A typo saved here is a reviewer
    // that fails to start, days later, from a button with no field on it.
    await expect(
      writeSettings(await home(), { codingStyle: "", workflowRules: "", reviewModel: "gpt-4" }),
    ).rejects.toThrow();
  });

  it("takes rules from a client that has never heard of the field", async () => {
    const dir = await home();
    await writeSettings(dir, { codingStyle: "terse", workflowRules: "" });

    expect(await readSettings(dir)).toEqual({
      codingStyle: "terse", workflowRules: "", reviewModel: "opus", roleModels: {},
      reasoningEffort: "medium", headroom: true, pinnedManagedKeyId: null, showOpenRouter: false, peerMessages: false,
    });
  });

  it("keeps a model written into the file by hand", async () => {
    // The CLI takes full model names as well as aliases, and a file is a
    // reasonable place to put one. Reading is lenient; only saving is fussy.
    const dir = await home();
    await writeFile(join(dir, "settings.json"), JSON.stringify({ reviewModel: "claude-fable-5" }));

    expect((await readSettings(dir)).reviewModel).toBe("claude-fable-5");
  });
});

describe("the headroom toggle", () => {
  it("is on for a settings file written before it existed", async () => {
    // On by default because it does nothing unless the binary is installed -
    // an old file must not read as a choice the developer never made.
    const dir = await home();
    await writeFile(join(dir, "settings.json"), JSON.stringify({ codingStyle: "terse" }));

    expect((await readSettings(dir)).headroom).toBe(true);
  });

  it("keeps a saved off", async () => {
    const dir = await home();
    await writeSettings(dir, { codingStyle: "", workflowRules: "", headroom: false });

    expect((await readSettings(dir)).headroom).toBe(false);
  });
});

describe("a settings file from before Devin was removed (#218)", () => {
  it("still parses, and the showDevin key is dropped", async () => {
    const dir = await home();
    await writeFile(join(dir, "settings.json"), JSON.stringify({ codingStyle: "terse", showDevin: true }));

    const settings = await readSettings(dir);
    expect(settings.codingStyle).toBe("terse");
    expect("showDevin" in settings).toBe(false);
  });

  it("drops it from a save too, rather than writing it back", async () => {
    const dir = await home();
    await writeSettings(dir, { codingStyle: "", workflowRules: "", showDevin: true });

    expect("showDevin" in await readSettings(dir)).toBe(false);
    expect(JSON.parse(await readFile(join(dir, "settings.json"), "utf8"))).not.toHaveProperty("showDevin");
  });

  it("drops a role default on a retired model and keeps the rest", async () => {
    const dir = await home();
    await writeFile(join(dir, "settings.json"), JSON.stringify({
      roleModels: { implementer: "devin:swe-2", reviewer: "devin", researcher: "sonnet" },
    }));

    expect((await readSettings(dir)).roleModels).toEqual({ researcher: "sonnet" });
  });

  it("resets a retired review model to the default", async () => {
    for (const reviewModel of ["devin", "devin:adaptive"]) {
      const dir = await home();
      await writeFile(join(dir, "settings.json"), JSON.stringify({ reviewModel }));
      expect((await readSettings(dir)).reviewModel).toBe(DEFAULT_MODEL);
    }
  });

  it("lets the cockpit save what it read back, rather than refusing the retired value", async () => {
    // The page posts every setting it loaded. Read leniently but saved
    // strictly, a Devin value carried through would refuse every save.
    const dir = await home();
    await writeFile(join(dir, "settings.json"), JSON.stringify({
      codingStyle: "terse", reviewModel: "devin", roleModels: { implementer: "devin:swe-2", researcher: "haiku" },
    }));

    const draft = { ...(await readSettings(dir)), workflowRules: "verify first" };
    await expect(writeSettings(dir, draft)).resolves.toBeDefined();

    const saved = await readSettings(dir);
    expect(saved.workflowRules).toBe("verify first");
    expect(saved.reviewModel).toBe(DEFAULT_MODEL);
    expect(saved.roleModels).toEqual({ researcher: "haiku" });
  });
});

describe("the show-OpenRouter toggle (#141)", () => {
  it("is off for a settings file written before it existed", async () => {
    // Anthropic's four are what this bench runs on without a key - an
    // old file must not read as having asked for the rest of the catalogue.
    const dir = await home();
    await writeFile(join(dir, "settings.json"), JSON.stringify({ codingStyle: "terse" }));

    expect((await readSettings(dir)).showOpenRouter).toBe(false);
  });

  it("keeps a saved on", async () => {
    const dir = await home();
    await writeSettings(dir, { codingStyle: "", workflowRules: "", showOpenRouter: true });

    expect((await readSettings(dir)).showOpenRouter).toBe(true);
  });
});

describe("what each kind of work runs on", () => {
  it("keeps only what the developer has actually changed", async () => {
    // Not a copy of all six. A table written into the file is a table that
    // stops following the built-in one the moment a model is renamed.
    const dir = await home();
    await writeSettings(dir, {
      codingStyle: "", workflowRules: "",
      roleModels: { researcher: "haiku" },
    });

    expect((await readSettings(dir)).roleModels).toEqual({ researcher: "haiku" });
  });

  it("refuses a model this bench could not run", async () => {
    await expect(writeSettings(await home(), {
      codingStyle: "", workflowRules: "", roleModels: { researcher: "gpt-4" },
    })).rejects.toThrow();
  });

  it("reads a file written before roles had models of their own", async () => {
    const dir = await home();
    await writeFile(join(dir, "settings.json"), JSON.stringify({ reviewModel: "haiku" }));

    expect((await readSettings(dir)).roleModels).toEqual({});
  });
});
