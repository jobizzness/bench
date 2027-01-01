import { BROWSER_SECTIONS, MACHINE_SECTIONS, type Section, type SectionId } from "./settingsSections.js";

/** The list of sections: beside the open one on a wide screen, and the first
 * thing you see on a phone. */
export function SettingsNav({ current, machineName, onPick }: {
  current: SectionId;
  /** Null for the machine that served this page. */
  machineName: string | null;
  onPick: (id: SectionId) => void;
}) {
  const group = (name: string, sections: readonly Section[]) => (
    <>
      <p className="settings-nav-group">{name}</p>
      {sections.map(({ id, label }) => (
        <button
          type="button" key={id} className="settings-nav-item" data-section={id}
          aria-current={id === current ? "page" : undefined}
          onClick={() => onPick(id)}
        >
          {label}
        </button>
      ))}
    </>
  );

  return (
    <nav className="settings-nav" aria-label="Settings">
      <h2>Settings</h2>
      {group(`Saved on ${machineName ?? "this machine"}`, MACHINE_SECTIONS)}
      {group("Only in this browser", BROWSER_SECTIONS)}
    </nav>
  );
}
