import type { ReactNode } from "react";
import type { SectionId } from "./settingsSections.js";

/** One page of the settings window. Every page stays mounted and only one is
 * shown, so leaving a page never throws away what was typed on it. */
export function SettingsSection({ id, current, title, lead, foot, children }: {
  id: SectionId;
  current: SectionId;
  title: string;
  lead?: string;
  /** Held to the bottom edge, below whatever scrolls. */
  foot?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="settings-section" data-section={id} aria-label={title} hidden={id !== current}>
      <div className="settings-scroll">
        <h3>{title}</h3>
        {lead && <p className="settings-lead">{lead}</p>}
        {children}
      </div>
      {foot}
    </section>
  );
}
