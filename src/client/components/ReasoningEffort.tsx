import { REASONING_EFFORT_NOTE } from "../../shared/models.js";
import type { Settings } from "../../shared/settings.js";

type Effort = Settings["reasoningEffort"];

const CHOICES: readonly [Effort, string][] = [
  ["none", "Off"], ["low", "Low"], ["medium", "Medium"], ["high", "High"],
];

export function ReasoningEffort({ value, onChange }: { value: Effort; onChange: (value: Effort) => void }) {
  return (
    <div className="setting-row">
      <div>
        <label className="setting-name" htmlFor="s-reasoning-effort">Reasoning effort</label>
        <p className="setting-note">{REASONING_EFFORT_NOTE}</p>
      </div>
      <select
        id="s-reasoning-effort" className="setting-button"
        value={value}
        onChange={(event) => onChange(event.target.value as Effort)}
      >
        {CHOICES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </div>
  );
}
