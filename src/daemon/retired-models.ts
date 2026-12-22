import { DEFAULT_MODEL } from "../shared/models.js";
import type { Settings } from "../shared/settings.js";
import type { SessionRecord } from "./store.js";

/**
 * Load-time migration for runtimes Bench no longer ships.
 *
 * Devin was removed (#218). A specialist stored on `devin` or `devin:<family>`
 * must still load, so it is moved to the default Claude model, and the claim
 * to a conversation is dropped with it: that conversation lives in a runtime
 * that is gone, and asking Claude to resume it is the "no conversation found"
 * crash. Nothing else about the specialist changes.
 */
export function isRetiredModel(model: string): boolean {
  return model === "devin" || model.startsWith("devin:");
}

/** Moves one record off a retired model, in place. Returns the model it was
 * on, or null when it was not on one. */
export function retireRecord(record: SessionRecord): string | null {
  if (!isRetiredModel(record.model)) return null;
  const was = record.model;
  record.model = DEFAULT_MODEL;
  record.resumable = false;
  delete record.runtimeSessionId;
  return was;
}

/**
 * The same for settings saved while Devin existed: a role default on a
 * retired model is dropped, so the role falls back to the default the way an
 * unset one does, and a retired review model is reset to the default. Left
 * alone, Claude would be started on a model id it does not know, and every
 * later save from the cockpit would be refused for carrying it back.
 */
export function retireSettings(settings: Settings): Settings {
  const roleModels = Object.fromEntries(
    Object.entries(settings.roleModels).filter(([, model]) => !isRetiredModel(model)),
  );
  const reviewModel = isRetiredModel(settings.reviewModel) ? DEFAULT_MODEL : settings.reviewModel;
  return { ...settings, roleModels, reviewModel };
}
