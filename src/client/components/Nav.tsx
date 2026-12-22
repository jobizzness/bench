import type { CSSProperties } from "react";
import { NowMark } from "./NowMark.js";
import { StationMark } from "./StationMark.js";

export type View = "now" | "workstations" | "specialist";

/**
 * The two places that are not a specialist.
 *
 * One highlight that slides between them rather than two that switch, so the
 * eye is carried to where it went. It fades out where it stands when a
 * specialist is open: neither of these is where you are then.
 */
export function Nav({ view, waiting, bump, awake, onNow, onWorkstations }: {
  view: View;
  waiting: number;
  /** See `useBump`. */
  bump: number;
  awake: number;
  onNow: () => void;
  onWorkstations: () => void;
}) {
  const at = view === "workstations" ? 1 : 0;
  return (
    <nav id="nav" aria-label="Bench" data-view={view} style={{ "--nav-at": at } as CSSProperties}>
      <span className="nav-glider" aria-hidden="true" />
      <button type="button" id="nav-now" aria-current={view === "now" ? "page" : undefined} onClick={onNow}>
        <NowMark />
        <span className="nav-name">Now</span>
        {waiting > 0 && (
          <span key={bump} className="nav-count" data-bumped={bump > 0} aria-label={`${waiting} waiting on you`}>
            {waiting}
          </span>
        )}
      </button>
      <button
        type="button" id="nav-workstations"
        aria-current={view === "workstations" ? "page" : undefined}
        onClick={onWorkstations}
      >
        <StationMark />
        <span className="nav-name">Workstations</span>
        {awake > 0 && <span className="nav-note">{awake} awake</span>}
      </button>
    </nav>
  );
}
