import { useEffect, useRef, useState } from "react";
import { houseRules, type Settings } from "../../shared/settings.js";
import { SettingsSection } from "./SettingsSection.js";
import type { SectionId } from "./settingsSections.js";
import type { SettingsStore } from "./useSettings.js";

type Rules = Pick<Settings, "codingStyle" | "workflowRules">;

const PLACEHOLDER: Rules = {
  codingStyle:
    "Comments say why, never what.\nNo new dependencies without asking.\nTests read as sentences about behaviour.",
  workflowRules:
    "Run the tests before you say it passes.\nKeep the checklist current.\nAsk before touching a migration.",
};

/**
 * How you want work done, said once. Every specialist is told it at the start
 * of every turn - including the ones already running, which is why the rules
 * ride the framing rather than the system prompt.
 *
 * The one page with a Save, because it is the one page you type prose into:
 * half a rule sent on every keystroke is half a rule somebody works to.
 */
export function HouseRules({ store, open, current }: {
  store: SettingsStore;
  open: boolean;
  current: SectionId;
}) {
  const { settings, loaded, change } = store;
  // Only the boxes that were typed in. Kept across a close, so Escape at the
  // wrong moment does not cost you what you had written.
  const [draft, setDraft] = useState<Partial<Rules>>({});
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { if (open && loaded) first.current?.focus(); }, [open, loaded]);

  const rules: Rules = { codingStyle: settings.codingStyle, workflowRules: settings.workflowRules, ...draft };
  const edited = loaded
    && (rules.codingStyle !== settings.codingStyle || rules.workflowRules !== settings.workflowRules);

  // Composed by the same function the daemon uses, so what is shown is what
  // is sent rather than a description of it.
  const framing = houseRules({ ...settings, ...rules });

  const save = async () => {
    setBusy(true);
    if (await change(rules)) setDraft({});
    setBusy(false);
  };

  const foot = edited && (
    <div className="settings-foot">
      <p>Unsaved changes</p>
      <button type="button" id="s-discard" disabled={busy} onClick={() => setDraft({})}>Discard</button>
      <button type="button" id="s-save" disabled={busy} onClick={() => void save()}>Save rules</button>
    </div>
  );

  return (
    <SettingsSection
      id="rules" current={current} title="House rules" foot={foot}
      lead="Every specialist reads these at the start of every turn."
    >
      <label className="setting-name" htmlFor="s-style">How code should read</label>
      <textarea
        id="s-style" className="setting-field" rows={5} ref={first}
        disabled={!loaded || busy}
        placeholder={PLACEHOLDER.codingStyle}
        value={rules.codingStyle}
        onChange={(event) => setDraft({ ...draft, codingStyle: event.target.value })}
      />

      <label className="setting-name" htmlFor="s-workflow">How work should go</label>
      <textarea
        id="s-workflow" className="setting-field" rows={5}
        disabled={!loaded || busy}
        placeholder={PLACEHOLDER.workflowRules}
        value={rules.workflowRules}
        onChange={(event) => setDraft({ ...draft, workflowRules: event.target.value })}
      />
      <p className="setting-note">Specialists are asked to follow these. Nothing enforces them.</p>

      <details id="s-preview">
        <summary>See what a specialist is told</summary>
        <pre id="s-framing">
          {framing === "" ? "Nothing. With both boxes empty, no house rules are sent at all." : framing}
        </pre>
      </details>
    </SettingsSection>
  );
}
