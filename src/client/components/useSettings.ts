import { useCallback, useEffect, useRef, useState } from "react";
import { authFetch, postJson } from "../api.js";
import { NO_SETTINGS, type Settings } from "../../shared/settings.js";

export interface SettingsStore {
  /** What the daemon holds, plus any change still on its way there. */
  settings: Settings;
  /** False until the daemon has said what it holds. Nothing may be saved
   * before then: a save sends the whole object, and sending the defaults
   * would erase rules that simply had not arrived yet. */
  loaded: boolean;
  error: string;
  /** Sends one change. Resolves true once the daemon has it. */
  change: (patch: Partial<Settings>) => Promise<boolean>;
}

/**
 * The daemon's settings, one change at a time.
 *
 * The API takes the whole object, so two switches flipped quickly are two
 * whole objects racing. Everything here goes through one queue instead, and
 * each save is built from what the daemon last accepted at the moment it is
 * sent - a refused change is not carried along by the one after it.
 */
export function useSettings(open: boolean): SettingsStore {
  const [settings, setSettings] = useState<Settings>(NO_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");

  const accepted = useRef<Settings>(NO_SETTINGS);
  const pending = useRef<Partial<Settings>[]>([]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const show = () => setSettings(Object.assign({}, accepted.current, ...pending.current));

  useEffect(() => {
    if (!open) return;
    let live = true;
    setError("");
    setLoaded(false);
    queue.current = queue.current.then(async () => {
      const res = await authFetch("/api/settings").catch(() => null);
      if (!live) return;
      if (!res?.ok) { setError("Could not read your settings. Close this and open it again."); return; }
      accepted.current = { ...NO_SETTINGS, ...((await res.json()).settings ?? {}) };
      if (!live) return;
      show();
      setLoaded(true);
    });
    return () => { live = false; };
  }, [open]);

  const change = useCallback((patch: Partial<Settings>) => {
    pending.current = [...pending.current, patch];
    show();
    const sent = queue.current.then(async () => {
      const next = { ...accepted.current, ...patch };
      const refusal = await post(next);
      if (refusal === null) accepted.current = next;
      setError(refusal ?? "");
      pending.current = pending.current.filter((other) => other !== patch);
      show();
      return refusal === null;
    });
    queue.current = sent;
    return sent;
  }, []);

  return { settings, loaded, error, change };
}

/** Null when it was accepted, otherwise why it was not. */
async function post(settings: Settings): Promise<string | null> {
  try {
    const res = await postJson("/api/settings", settings);
    if (res.ok) return null;
    return (await res.json().catch(() => ({}))).error ?? "Could not save that change.";
  } catch {
    return "Could not reach Bench, so that change was not saved.";
  }
}
