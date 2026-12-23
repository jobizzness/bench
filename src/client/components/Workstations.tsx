import { useState } from "react";
import { getAuth } from "firebase/auth";
import { postJson } from "../api.js";
import { firebaseApp, firestore } from "../firebase-app.js";
import { relativeTime } from "../format.js";
import { forgetMachine } from "../remote-roster.js";
import { wantsAttention } from "../waiting.js";
import { platformName, rowsOn, shortName, stationKey, type StationState, type Workstation } from "../workstations.js";
import { PowerCard, PowerSection } from "./PowerSection.js";
import { usePower } from "./usePower.js";
import type { PowerTarget } from "../power.js";
import type { PowerAction } from "../../shared/power.js";
import { BackMark } from "./BackMark.js";
import { useBenchActions, useBenchState } from "./context.js";
import { useTick } from "./useTick.js";

const STATE_WORD: Record<StationState, string> = {
  awake: "Awake", quiet: "Awake", waking: "Waking", asleep: "Asleep",
};

/**
 * Every computer running Bench on this account, and who is on each.
 *
 * A machine used to be a badge on a row, which only existed while it had a
 * specialist to be drawn on. This is where one is a thing in its own right:
 * whether it is up, whether it is saying anything, and what to do about it.
 */
export function Workstations({ onNewOn, signedIn, onSignIn, onBack }: {
  /** Start a specialist on this machine. */
  onNewOn: (key: string) => void;
  signedIn: boolean;
  onSignIn: () => void;
  /** Back to the roster, on a phone, where this page covers it. */
  onBack: () => void;
}) {
  const { workstations } = useBenchState();
  // "Heard from 2m ago" has to move on its own; a machine that has gone
  // quiet is exactly the one that will not cause a render.
  useTick(15_000);
  const { placed, act } = usePower(workstations);

  return (
    <section id="workstations">
      <div className="page">
        <button type="button" className="page-back" aria-label="Back to roster" onClick={onBack}><BackMark /></button>
        <h2 className="page-title">Workstations</h2>
        <p className="page-note">Every computer running Bench on your account.</p>

        {workstations.length > 0 || placed.alone.length > 0
          ? (
            <ul id="stations">
              {workstations.map((station) => (
                <Station
                  key={stationKey(station)} station={station} onNew={() => onNewOn(stationKey(station))}
                  power={placed.byStation.get(stationKey(station))} act={act}
                />
              ))}
              {placed.alone.map((target) => <PowerCard key={target.name} target={target} act={act} />)}
            </ul>
          )
          : <p className="station-say">No computer has reported in yet. Start Bench on one with remote turned on.</p>}

        {!signedIn && (
          <p className="station-say">
            <button type="button" className="link" onClick={onSignIn}>Sign in</button> to see your other computers here.
          </p>
        )}
      </div>
    </section>
  );
}

function Station({ station, onNew, power, act }: {
  station: Workstation;
  onNew: () => void;
  power?: PowerTarget;
  act: (target: PowerTarget, action: PowerAction) => Promise<string | null>;
}) {
  const { rows } = useBenchState();
  const { select } = useBenchActions();
  const [name, setName] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const here = rowsOn(station, rows);
  const asleep = station.state === "asleep";
  const short = shortName(station.name);

  const rename = async () => {
    const next = (name ?? "").trim();
    if (next === "" || next === station.name) { setName(null); return; }
    setBusy(true);
    setError("");
    try {
      const res = await postJson("/api/remote/machine", { name: next }, { machine: station.ref });
      if (!res.ok) throw new Error();
      setName(null);
    } catch {
      setError("Could not rename it. Check it is still awake and try again.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const uid = getAuth(firebaseApp()).currentUser?.uid;
    if (!uid || station.id === null) return;
    setBusy(true);
    setError("");
    try {
      await forgetMachine(firestore(), uid, station.id);
    } catch {
      setError("Could not remove it. Check the connection and try again.");
      setBusy(false);
    }
  };

  const facts = [
    station.here ? "This computer" : null,
    short !== station.name ? station.name : null,
    platformName(station.platform) || null,
    station.version ? `Bench ${station.version}` : null,
    station.lastSeen ? `heard from ${relativeTime(new Date(station.lastSeen).toISOString())}` : null,
  ].filter((fact) => fact !== null);

  return (
    <li className="station" data-state={station.state}>
      <div className="station-head">
        <div className="station-who">
          <h3>
            <span className="station-dot" aria-hidden="true" />
            {name === null
              ? <span className="station-name">{short}</span>
              : (
                <input
                  className="station-rename" autoFocus value={name} disabled={busy} aria-label="Workstation name"
                  onChange={(event) => setName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") { event.preventDefault(); void rename(); }
                    if (event.key === "Escape") setName(null);
                  }}
                />
              )}
            <span className="station-state">{STATE_WORD[station.state]}</span>
          </h3>
          <p className="station-facts">{facts.map((fact) => <span key={fact}>{fact}</span>)}</p>
        </div>

        <div className="station-actions">
          {/* Renaming is something its own daemon does, so it has to be up and
              have a name on the account to change. */}
          {!asleep && station.id !== null && (name === null
            ? <button type="button" onClick={() => setName(station.name)}>Rename</button>
            : <button type="button" disabled={busy} onClick={() => void rename()}>Save name</button>)}
          {!asleep && <button type="button" className="station-new" onClick={onNew}>New specialist here</button>}
          {asleep && !station.here && (confirming
            ? (
              <>
                <button type="button" disabled={busy} onClick={() => setConfirming(false)}>Keep it</button>
                <button type="button" className="station-remove" disabled={busy} onClick={() => void remove()}>
                  {busy ? "Removing" : "Remove"}
                </button>
              </>
            )
            : <button type="button" onClick={() => setConfirming(true)}>Remove from list</button>)}
        </div>
      </div>

      {power && <PowerSection target={power} act={act} />}
      {confirming && !busy && <p className="station-say">It comes back by itself if Bench starts on it again.</p>}
      {error && <p className="station-say station-error" role="alert">{error}</p>}
      {station.slow && <p className="station-say">Near today's Firestore limit, so it is updating more slowly.</p>}
      {here.length === 0 && !confirming && <p className="station-say">{nobody(station)}</p>}

      {here.length > 0 && (
        <ul className="station-rows">
          {here.map((row) => (
            <li key={row.id}>
              <button type="button" data-status={row.status} data-waiting={wantsAttention(row)} onClick={() => select(row.id)}>
                <span className="station-row-dot" aria-hidden="true" />
                <span className="station-row-name">{row.label}</span>
                <span className="station-row-detail">{row.detail}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Why a machine has nobody under it, which is four different facts. */
function nobody(station: Workstation): string {
  if (station.state === "asleep") return station.here
    ? "Bench is not answering. It reconnects by itself once it is running."
    : "Start Bench on it to bring it back.";
  if (station.state === "waking") return "It is up. Waiting for it to say who is on it.";
  if (station.here || station.state === "awake") return "Nobody is working here yet.";
  return "It is up, but nothing on it is shared. Turn on broadcast for a specialist there, or start one from here.";
}
