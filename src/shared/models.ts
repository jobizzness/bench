import { isAutoRouter } from "./auto-routers.js";

/**
 * The models a specialist can be run on.
 *
 * Three kinds.
 *
 * Anthropic's are the aliases `claude --model` takes, not pinned model names:
 * an alias follows the latest release, which is what you want a bench of
 * long-lived specialists pointed at. The resolved name is carried alongside
 * so the cockpit can show what an alias means today rather than asking you to
 * know - it was read out of the CLI, by running each one. These go straight
 * to Anthropic on whatever login the machine already has.
 *
 * OpenRouter ids contain a slash (`google/gemini-3.7-flash`) and are not
 * listed here at all. That list is fetched from OpenRouter, because a
 * hand-maintained one is a list that goes stale silently: this file once
 * named Gemini models that no longer existed while the ones people wanted
 * were missing, and nothing about it looked wrong. See daemon/openrouter.ts.
 *
 * A third kind: local runtimes. These are bare ids with no slash, and they
 * are not in MODELS — they are neither Anthropic aliases nor OpenRouter ids.
 * Antigravity (`agy`, `agy:<model>`) is the one there is. `isModelId` accepts
 * them explicitly; `isProxied` correctly returns false for them; `modelLabel`
 * gives them a human name. Their models are namespaced with a colon, not a
 * slash, on purpose - `isProxied` treats any id containing `/` as an
 * OpenRouter model.
 */
export interface Model {
  /** What is passed to `claude --model`. */
  id: string;
  label: string;
  /** What the alias resolved to when this list was last checked - or, where
   * `pinned`, the exact model Bench asks the CLI for. */
  resolves: string;
  /**
   * Passed to the CLI as `resolves` rather than as the alias (#224). The
   * alias follows whatever the installed Claude Code maps it to, which lags
   * a release: 2.1.347 still sent `sonnet` to 5.5 after 5.6 was served.
   * Pinning keeps the stored id (`opus`) stable - nothing to migrate - while
   * Bench decides which model that means.
   */
  pinned?: boolean;
}

/**
 * The id for the Antigravity local runtime.
 *
 * A local runtime that runs the `agy` CLI installed on
 * the machine. Not in MODELS — it is neither an Anthropic alias nor an
 * OpenRouter id. A bare id with no slash, so `isProxied` correctly returns
 * false and `viaFor` returns undefined without needing an OpenRouter key.
 */
export const ANTIGRAVITY_MODEL = "antigravity";
export const AGY_MODEL = "agy";

/** What namespaces an Antigravity model id: `agy:gemini-3.8-flash-high`.
 * Also supports `antigravity:`. Colon, not a slash, on purpose. */
export const ANTIGRAVITY_PREFIX = "agy:";
export const ANTIGRAVITY_LONG_PREFIX = "antigravity:";

/** Whether this id names the Antigravity runtime at all — bare default or namespaced. */
export function isAntigravityModel(id: string): boolean {
  return id === AGY_MODEL || id === ANTIGRAVITY_MODEL || id.startsWith(ANTIGRAVITY_PREFIX) || id.startsWith(ANTIGRAVITY_LONG_PREFIX);
}

/**
 * The model to pass to `agy --model`, extracted from a namespaced id —
 * `"gemini-3.8-flash-high"` from `"agy:gemini-3.8-flash-high"`.
 * Undefined for the bare default and for anything not an Antigravity id.
 */
export function antigravityModelOf(id: string): string | undefined {
  if (id.startsWith(ANTIGRAVITY_PREFIX)) return id.slice(ANTIGRAVITY_PREFIX.length);
  if (id.startsWith(ANTIGRAVITY_LONG_PREFIX)) return id.slice(ANTIGRAVITY_LONG_PREFIX.length);
  return undefined;
}

export const MODELS: readonly Model[] = [
  { id: "opus", label: "Opus 5.6", resolves: "claude-opus-5-6", pinned: true },
  { id: "sonnet", label: "Sonnet 5.6", resolves: "claude-sonnet-5-6", pinned: true },
  { id: "fable", label: "Fable 5", resolves: "claude-fable-5" },
  { id: "haiku", label: "Haiku 4.5", resolves: "claude-haiku-4-5-20251001" },
];

/** What to hand `claude --model` for a model id: the exact model for a pinned
 * alias, anything else verbatim. */
export function cliModel(id: string): string {
  const known = MODELS.find((m) => m.id === id);
  return known?.pinned ? known.resolves : id;
}

/** What a specialist runs on unless someone says otherwise. */
export const DEFAULT_MODEL = "opus";

/**
 * The one sentence explaining what reasoning effort does, said the same way
 * everywhere it is offered - the model picker, the new-specialist form, and
 * Settings.
 *
 * It used to be three hand-written variants, each naming specific third-party
 * models (Gemini 3.1 Pro Preview/3.7 Pro, OpenAI o1/o3) rather than the thing
 * that actually determines whether it does anything: whether the model is
 * reached through OpenRouter. `reasoning-effort` is read in exactly one place,
 * the OpenRouter/Gemini proxy - see daemon/gemini.ts - so naming a vendor was
 * always going to go stale the next time OpenRouter added or dropped one.
 */
export const REASONING_EFFORT_NOTE =
  "Applies to models run through OpenRouter. Has no effect on Anthropic's own.";

/**
 * Whether this bench will accept the name.
 *
 * An OpenRouter id is accepted on its shape rather than checked against the
 * catalogue: the catalogue is a network call, this is called on every save,
 * and a model that OpenRouter has never heard of comes back as its own clear
 * error from the one place that can actually say so.
 */
export function isModelId(value: unknown): value is string {
  if (typeof value !== "string" || value === "") return false;
  if (value.startsWith(ANTIGRAVITY_PREFIX)) return value.length > ANTIGRAVITY_PREFIX.length;
  if (value.startsWith(ANTIGRAVITY_LONG_PREFIX)) return value.length > ANTIGRAVITY_LONG_PREFIX.length;
  return MODELS.some((m) => m.id === value)
    || value === AGY_MODEL
    || value === ANTIGRAVITY_MODEL
    || value.includes("/");
}

/** Whether the model is reached through OpenRouter rather than direct. */
export function isProxied(id: string): boolean {
  return id.includes("/");
}

/**
 * A model is not refused for being unknown to this list. The CLI takes full
 * model names too, and a record written before a model was added still has to
 * open - so an unrecognised one is shown as itself rather than replaced.
 *
 * An OpenRouter id is shown without its vendor prefix, because the vendor is
 * already how the picker groups them and repeating it in every row is noise:
 * `google/gemini-3.7-flash` reads as "gemini-3.7-flash" under a Google
 * heading.
 */
export function modelLabel(id: string): string {
  if (id === AGY_MODEL || id === ANTIGRAVITY_MODEL) return "Antigravity";
  if (id.startsWith(ANTIGRAVITY_PREFIX)) return `Antigravity: ${id.slice(ANTIGRAVITY_PREFIX.length)}`;
  if (id.startsWith(ANTIGRAVITY_LONG_PREFIX)) return `Antigravity: ${id.slice(ANTIGRAVITY_LONG_PREFIX.length)}`;
  const known = MODELS.find((m) => m.id === id);
  if (known) return known.label;
  const slash = id.indexOf("/");
  return slash === -1 ? id : id.slice(slash + 1);
}

/**
 * What to call the model a specialist is actually running on right now.
 *
 * `openrouter/auto` names a policy, not a model - it says nothing about what
 * the last turn ran on or cost. Once a turn has actually been answered, that
 * is the more honest thing to show, with the policy kept alongside as a tag
 * rather than dropped. A router that changed its mind mid-turn can have
 * answered under more than one model; the first is shown, in the order it was
 * first seen, which is the same ordering `turnAnsweredBy` already keeps.
 */
export function runningModelLabel(model: string, answeredBy: readonly string[] | null | undefined): string {
  if (isAntigravityModel(model)) {
    if (!answeredBy || answeredBy.length === 0) return modelLabel(model);
    const resolved = answeredBy[0];
    if (resolved === AGY_MODEL || resolved === ANTIGRAVITY_MODEL) return "Antigravity";
    if (resolved.startsWith(ANTIGRAVITY_PREFIX) || resolved.startsWith(ANTIGRAVITY_LONG_PREFIX)) {
      return modelLabel(resolved);
    }
    return `Antigravity: ${resolved}`;
  }
  if (!isAutoRouter(model) || !answeredBy || answeredBy.length === 0) return modelLabel(model);
  return `${modelLabel(answeredBy[0])} <auto>`;
}
