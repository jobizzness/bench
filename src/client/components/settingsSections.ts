export type SectionId = "rules" | "models" | "connections" | "appearance" | "notifications" | "hidden";

export interface Section { id: SectionId; label: string }

/** Grouped by where a setting is kept, because that is what decides who else
 * sees a change: every specialist on the machine, or this screen alone. */
export const MACHINE_SECTIONS: readonly Section[] = [
  { id: "rules", label: "House rules" },
  { id: "models", label: "Models" },
  { id: "connections", label: "Connections" },
];

export const BROWSER_SECTIONS: readonly Section[] = [
  { id: "appearance", label: "Appearance" },
  { id: "notifications", label: "Notifications" },
  { id: "hidden", label: "Hidden projects" },
];
