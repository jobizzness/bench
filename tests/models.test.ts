import { describe, it, expect } from "vitest";
import {
  MODELS,
  AGY_MODEL,
  ANTIGRAVITY_MODEL,
  ANTIGRAVITY_PREFIX,
  antigravityModelOf,
  isAntigravityModel,
  modelLabel,
  runningModelLabel,
  isProxied,
  isModelId,
  DEFAULT_MODEL,
} from "../src/shared/models.js";

describe("the models this file names", () => {
  it("is Anthropic's four, and only those", () => {
    // Everything else now comes from OpenRouter at runtime. A hand-kept list
    // of other people's models is one that goes stale invisibly - this file
    // once named Gemini versions that no longer existed, and nothing about it
    // looked wrong.
    expect(MODELS.map((m) => m.id)).toEqual(["opus", "sonnet", "fable", "haiku"]);
    expect(DEFAULT_MODEL).toBe("opus");
  });

  it("has no duplicate ids", () => {
    expect(new Set(MODELS.map((m) => m.id)).size).toBe(MODELS.length);
  });
});

describe("which models need OpenRouter", () => {
  it("is decided by the slash", () => {
    expect(isProxied("google/gemini-3.7-flash")).toBe(true);
    expect(isProxied("opus")).toBe(false);
    expect(isProxied("claude-opus-5")).toBe(false);
  });
});

describe("what this bench will accept as a model", () => {
  it("takes its own four", () => {
    for (const id of ["opus", "sonnet", "fable", "haiku"]) {
      expect(isModelId(id)).toBe(true);
    }
  });

  it("takes any OpenRouter id on its shape", () => {
    // Not checked against the catalogue: that is a network call, this runs on
    // every save, and a model OpenRouter has never heard of comes back as its
    // own clear error from the one place that can actually say so.
    expect(isModelId("google/gemini-3.7-flash")).toBe(true);
    expect(isModelId("some-vendor/some-model")).toBe(true);
  });

  it("refuses what is neither", () => {
    expect(isModelId("gpt-2")).toBe(false);
    expect(isModelId("")).toBe(false);
    expect(isModelId(null)).toBe(false);
  });
});

describe("what a model is called", () => {
  it("uses the friendly name for Anthropic's", () => {
    expect(modelLabel("opus")).toBe("Opus 5.6");
    expect(modelLabel("haiku")).toBe("Haiku 4.5");
  });

  it("drops the vendor prefix from an OpenRouter id", () => {
    // The vendor is already the heading it sits under, so repeating it in
    // every row is noise.
    expect(modelLabel("google/gemini-3.7-flash")).toBe("gemini-3.7-flash");
  });

  it("shows a name it has never heard of as itself", () => {
    expect(modelLabel("claude-3-5-sonnet-20241022")).toBe("claude-3-5-sonnet-20241022");
  });
});

describe("what a specialist is actually running on", () => {
  it("is just the model, pinned", () => {
    expect(runningModelLabel("haiku", null)).toBe("Haiku 4.5");
    expect(runningModelLabel("google/gemini-3.7-flash", null)).toBe("gemini-3.7-flash");
  });

  it("is the router's own name, on an auto router that has not answered yet", () => {
    expect(runningModelLabel("openrouter/auto", null)).toBe("auto");
    expect(runningModelLabel("openrouter/auto", [])).toBe("auto");
  });

  it("is what actually answered, tagged as auto, once it has", () => {
    expect(runningModelLabel("openrouter/auto", ["z-ai/glm-5.2"])).toBe("glm-5.2 <auto>");
  });

  it("uses the first model where a router answered under more than one", () => {
    expect(runningModelLabel("openrouter/auto", ["z-ai/glm-5.2", "deepseek/deepseek-v4-flash"]))
      .toBe("glm-5.2 <auto>");
  });

  it("leaves a pinned model alone even if answeredBy is somehow set", () => {
    // Should not happen - a model that answers for itself has nothing to
    // report there - but a stale field must not lie about what is pinned.
    expect(runningModelLabel("haiku", ["haiku"])).toBe("Haiku 4.5");
  });
});

describe("Devin, removed from Bench (#218)", () => {
  it("is no longer a model id this bench accepts, bare or namespaced", () => {
    expect(isModelId("devin")).toBe(false);
    expect(isModelId("devin:adaptive")).toBe(false);
    expect(isModelId("devin:swe-2")).toBe(false);
    expect(isModelId("devin:")).toBe(false);
  });
});

describe("Antigravity models", () => {
  it("is accepted by isModelId, bare or namespaced", () => {
    expect(isModelId(AGY_MODEL)).toBe(true);
    expect(isModelId(ANTIGRAVITY_MODEL)).toBe(true);
    expect(isModelId("agy:gemini-3.8-flash-high")).toBe(true);
    expect(isModelId("antigravity:gemini-3.8-flash-high")).toBe(true);
    expect(isModelId("agy:")).toBe(false);
    expect(isModelId("antigravity:")).toBe(false);
  });

  it("does not demand an OpenRouter key", () => {
    expect(isProxied(AGY_MODEL)).toBe(false);
    expect(isProxied(ANTIGRAVITY_MODEL)).toBe(false);
    expect(isProxied("agy:gemini-3.8-flash-high")).toBe(false);
    expect(isProxied("antigravity:gemini-3.8-flash-high")).toBe(false);
  });

  it("has a human-readable label", () => {
    expect(modelLabel(AGY_MODEL)).toBe("Antigravity");
    expect(modelLabel(ANTIGRAVITY_MODEL)).toBe("Antigravity");
    expect(modelLabel("agy:gemini-3.8-flash-high")).toBe("Antigravity: gemini-3.8-flash-high");
    expect(modelLabel("antigravity:gemini-3.8-flash-high")).toBe("Antigravity: gemini-3.8-flash-high");
  });

  it("is recognised by isAntigravityModel, bare or namespaced", () => {
    expect(isAntigravityModel(AGY_MODEL)).toBe(true);
    expect(isAntigravityModel(ANTIGRAVITY_MODEL)).toBe(true);
    expect(isAntigravityModel("agy:gemini-3.8-flash-high")).toBe(true);
    expect(isAntigravityModel("antigravity:gemini-3.8-flash-high")).toBe(true);
    expect(isAntigravityModel("opus")).toBe(false);
    expect(isAntigravityModel("devin")).toBe(false);
    expect(isAntigravityModel("google/gemini-3.7-flash")).toBe(false);
  });

  it("extracts the model agy --model wants, from a namespaced id", () => {
    expect(antigravityModelOf("agy:gemini-3.8-flash-high")).toBe("gemini-3.8-flash-high");
    expect(antigravityModelOf("antigravity:claude-opus-5-5-high")).toBe("claude-opus-5-5-high");
  });

  it("has no model to extract from bare agy or non-antigravity ids", () => {
    expect(antigravityModelOf(AGY_MODEL)).toBeUndefined();
    expect(antigravityModelOf(ANTIGRAVITY_MODEL)).toBeUndefined();
    expect(antigravityModelOf("opus")).toBeUndefined();
  });
});

describe("what a specialist is actually running on, for Antigravity", () => {
  it("shows Antigravity until a turn has resolved it", () => {
    expect(runningModelLabel(AGY_MODEL, null)).toBe("Antigravity");
    expect(runningModelLabel(AGY_MODEL, [])).toBe("Antigravity");
  });

  it("shows what the model actually resolved to, retaining Antigravity house", () => {
    expect(runningModelLabel(AGY_MODEL, ["gemini-3.8-flash-high"])).toBe("Antigravity: gemini-3.8-flash-high");
    expect(runningModelLabel(AGY_MODEL, [AGY_MODEL])).toBe("Antigravity");
  });

  it("shows what a named model resolved to, retaining Antigravity house and not tagged <auto>", () => {
    expect(runningModelLabel("agy:gemini-3.8-flash-high", ["gemini-3.8-flash-high"])).toBe("Antigravity: gemini-3.8-flash-high");
    expect(runningModelLabel("agy:gemini-3.8-flash-high", ["agy:gemini-3.8-flash-high"])).toBe("Antigravity: gemini-3.8-flash-high");
  });

  it("falls back to the model label before any turn has answered", () => {
    expect(runningModelLabel("agy:gemini-3.8-flash-high", null)).toBe("Antigravity: gemini-3.8-flash-high");
  });
});
