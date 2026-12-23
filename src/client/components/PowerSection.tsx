import { useState } from "react";
import { relativeTime } from "../format.js";
import type { PowerAction, PowerState } from "../../shared/power.js";
import { powerControls, type PowerTarget } from "../power.js";

const WORD: Record<PowerState, string> = {
  off: "Off", starting: "Starting", running: "Running", stopping: "Shutting down", unknown: "Unknown",
};

/**
 * Start, shut down and check a machine that may have no daemon to ask, by way
 * of the computer that controls it (#215). The state is what its configured
 * `status` command last said, and how long ago.
 */
export function PowerSection({ target, act }: {
  target: PowerTarget;
  act: (target: PowerTarget, action: PowerAction) => Promise<string | null>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const controls = powerControls(target);
  const busy = target.running !== null;

  const go = async (action: PowerAction) => {
    setConfirming(false);
    setError("");
    setError((await act(target, action)) ?? "");
  };

  const refused = target.last !== null && target.last.code !== 0 && !busy && target.last.action !== "status" && target.last.action !== "start";
  const message = target.output.at(-1) ?? "";

  return (
    <div className="station-power" data-power={target.state}>
      <p className="station-say">
        <strong className="power-state">{WORD[target.state]}</strong>
        {target.state === "unknown" && target.line !== "" && <> ({target.line})</>}
        {target.checkedAt !== null && <> · last checked {relativeTime(new Date(target.checkedAt).toISOString())}</>}
        {" · "}through {target.controller.name}
      </p>

      {controls.note !== null && <p className="station-say">{controls.note}</p>}

      <div className="station-actions">
        {controls.start && <button type="button" className="station-new" onClick={() => void go("start")}>Start</button>}
        {controls.stop && !confirming && <button type="button" onClick={() => setConfirming(true)}>Shut down</button>}
        {controls.stop && confirming && (
          <>
            <button type="button" onClick={() => setConfirming(false)}>Keep it running</button>
            <button type="button" className="station-remove" onClick={() => void go("stop")}>Shut down now</button>
          </>
        )}
        {controls.force && <button type="button" className="station-remove" onClick={() => void go("stopForce")}>Shut down anyway</button>}
        {controls.check && <button type="button" onClick={() => void go("status")}>Check</button>}
        {busy && <button type="button" disabled>{target.running!.action === "start" ? "Starting" : target.running!.action === "status" ? "Checking" : "Shutting down"}</button>}
      </div>

      {refused && message !== "" && <p className="station-say station-error" role="alert">{message}</p>}
      {error && <p className="station-say station-error" role="alert">{error}</p>}
      {target.output.length > 0 && (busy || refused) && (
        <pre className="station-output" aria-label="Output">{target.output.join("\n")}</pre>
      )}
    </div>
  );
}

/** A target whose machine has no card of its own, because it has never been
 * up - or is not named by `matchHostname`. */
export function PowerCard({ target, act }: {
  target: PowerTarget;
  act: (target: PowerTarget, action: PowerAction) => Promise<string | null>;
}) {
  return (
    <li className="station" data-state="asleep">
      <div className="station-head">
        <div className="station-who">
          <h3><span className="station-dot" aria-hidden="true" /><span className="station-name">{target.label}</span></h3>
        </div>
      </div>
      <PowerSection target={target} act={act} />
    </li>
  );
}
