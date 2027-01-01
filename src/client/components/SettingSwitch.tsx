import type { ReactNode } from "react";

/** A setting that is on or off, and takes effect when it is flipped. */
export function SettingSwitch({ id, label, note, on, disabled, onChange }: {
  id: string;
  label: string;
  note: ReactNode;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="setting-row">
      <div>
        <label className="setting-name" htmlFor={id}>{label}</label>
        <p className="setting-note" id={`${id}-note`}>{note}</p>
      </div>
      <input
        type="checkbox" role="switch" className="setting-switch" id={id}
        aria-describedby={`${id}-note`}
        checked={on} disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </div>
  );
}
