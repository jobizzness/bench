import { useEffect, useRef, useState } from "react";
import { authFetch, getActiveMachine, isRemote, postJson, routeSession, type MachineRef } from "../api.js";
import { asRole, DEFAULT_ROLE, ROLES, ROLE_NOTE, type Role } from "../../shared/roles.js";
import { isProxied, modelLabel } from "../../shared/models.js";
import { ROLE_MODELS } from "../../shared/role-models.js";
import { ModelDialog } from "./ModelDialog.js";
import { LABEL_MAX, labelIsUsable, slugify } from "../../shared/slug.js";
import { platformName, shortName, stationKey, type Workstation } from "../workstations.js";
import { useBenchActions, useBenchState } from "./context.js";
import { showProject } from "../hidden.js";

interface Project { name: string; path: string }



/** Accepts either a listed repo name or a full absolute path. */
function resolveProject(projects: Project[], value: string): string | null {
  const match = projects.find((p) => p.name === value || p.path === value);
  if (match) return match.path;
  return value.startsWith("/") ? value : null;
}

/**
 * Two different jobs, and the difference is worth a sentence: a worktree is
 * private, the checkout is shared with the developer and with every other
 * specialist pointed at it.
 */
const WORKTREE_NOTE = {
  isolated: "Its own branch and files. Dependencies are linked from your checkout, never installed.",
  shared: "Works directly in your checkout, on the branch you have open - alongside you and any other specialist there.",
};

/** Where a new one goes when nobody said: beside the specialist you have
 * open, else this computer, else the first that is up. */
function startingStation(awake: Workstation[]): string | null {
  const active = getActiveMachine();
  const best = awake.find((station) => active !== null && station.id === active.machineId)
    ?? awake.find((station) => station.here) ?? awake[0];
  return best ? stationKey(best) : null;
}

/**
 * A specialist is created empty and waits. What it is for is the first thing
 * you type at it, not a field in here — this dialog only decides where it
 * lives and what it costs.
 */
export function NewSessionDialog({ open, on = null, project: wanted = "", onClose, onNeedKey }: {
  open: boolean;
  /** The machine it was asked for on, by `stationKey`. Null leaves it to
   * where you are: the open specialist's machine, or the one serving this
   * page. */
  on?: string | null;
  /** What to start the project field on. */
  project?: string;
  onClose: () => void;
  /** Take the developer to where an OpenRouter key is set. This dialog closes
   * on the way: Settings is a modal too, and two stacked on each other is a
   * back button nobody can find. */
  onNeedKey?: () => void;
}) {
  const { select } = useBenchActions();
  const { workstations } = useBenchState();
  const awake = workstations.filter((station) => station.state !== "asleep");
  const [station, setStation] = useState<string | null>(null);
  const chosen = awake.find((candidate) => stationKey(candidate) === station) ?? null;
  // Until the account's machines are known there is nothing to choose
  // between, and this falls back to what the page would have done anyway.
  const machine: MachineRef | null | undefined = chosen === null ? undefined : chosen.ref;
  const ref = useRef<HTMLDialogElement>(null);
  const projectRef = useRef<HTMLInputElement>(null);

  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState("");
  const [label, setLabel] = useState("");
  const [modelOpen, setModelOpen] = useState(false);
  const [role, setRole] = useState<Role>(DEFAULT_ROLE);
  /**
   * Null means "whatever this role runs on", which is what the field shows
   * until somebody picks something. Kept as null rather than resolved into a
   * model id so that changing the role changes the model with it - a picked
   * model is a decision and must survive, but an inherited one is not.
   */
  const [picked, setPicked] = useState<string | null>(null);
  const model = picked ?? ROLE_MODELS[role].preferred;
  const [isolated, setIsolated] = useState(true);
  const [reasoningEffort, setReasoningEffort] = useState<"none" | "low" | "medium" | "high">("medium");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    if (!open) { if (dialog.open) dialog.close?.(); return; }

    setError("");
    setProject(wanted);
    setLabel("");
    setPicked(null);
    setRole(DEFAULT_ROLE);
    setIsolated(true);
    setReasoningEffort("medium");
    setStation(on ?? startingStation(awake));
    dialog.showModal?.();
    projectRef.current?.focus();
    // `awake` is read once, as it opens: a heartbeat landing while the form
    // is being filled in must not move the choice under the developer.
  }, [open, on]);

  // Each machine has its own checkouts, so the list follows the choice.
  const machineKey = machine === undefined ? "" : machine?.machineId ?? "here";
  useEffect(() => {
    if (!open) return;
    let live = true;
    setProjects([]);
    void (async () => {
      const res = await authFetch("/api/projects", undefined, { machine }).catch(() => null);
      const found = res?.ok ? (await res.json()).projects : [];
      if (live) setProjects(found);
    })();
    return () => { live = false; };
  }, [open, machineKey]);

  const submit = async () => {
    setError("");

    const path = resolveProject(projects, project.trim());
    if (!path) {
      setError("Pick a project from the list, or type an absolute path.");
      projectRef.current?.focus();
      return;
    }
    if (!labelIsUsable(label)) {
      setError(`Give it a name - anything up to ${LABEL_MAX} characters.`);
      return;
    }

    setBusy(true);
    const target = machine === undefined ? getActiveMachine() : machine;
    try {
      const res = await postJson("/api/sessions", {
        project: path, label: label.trim(), role, model, isolated, reasoningEffort,
        // A specialist created from a remote cockpit that stays unbroadcast
        // is invisible in the only roster that made it - see #76.
        // The same goes for one made on another machine from here.
        ...(isRemote() || target !== null ? { broadcast: true } : {}),
      }, { machine });
      // The old prompt flow discarded this response, so a rejected request
      // produced no specialist and no explanation.
      if (!res.ok) {
        setError((await res.json()).error ?? "Could not create the specialist.");
        return;
      }
      // Making a specialist somewhere is the end of hiding that project:
      // otherwise the roster quietly refuses to show the thing you just made,
      // and the only clue is a count at the foot of the pane.
      showProject(path);
      // You made it to give it a job, so it is the one you want in front of
      // you. Leaving the old specialist on the stage meant finding the new
      // one in the roster yourself before you could say a word to it.
      const { id } = await res.json();
      if (id) {
        routeSession(String(id), target);
        select(String(id));
      }
      onClose();
    } catch {
      setError(`${chosen ? shortName(chosen.name) : "Bench"} did not answer. Nothing was created.`);
    } finally {
      setBusy(false);
    }
  };

  const labelIsBad = label.trim() !== "" && !labelIsUsable(label);

  return (
    <dialog id="new-dialog" className="sheet" ref={ref} onClose={onClose}>
      <form id="new-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <h2>New specialist</h2>

        {/* Only a question when there is more than one answer. */}
        {awake.length > 1 && (
          <fieldset id="f-stations">
            <legend>Run on</legend>
            {awake.map((candidate) => (
              <label key={stationKey(candidate)} className="station-choice">
                <input
                  type="radio" name="station" value={stationKey(candidate)}
                  checked={stationKey(candidate) === station}
                  onChange={() => setStation(stationKey(candidate))}
                />
                <span className="station-dot" aria-hidden="true" />
                <span className="station-choice-name">{shortName(candidate.name)}</span>
                <span className="station-choice-note">
                  {candidate.here ? "This computer" : platformName(candidate.platform)}
                </span>
              </label>
            ))}
          </fieldset>
        )}

        <label htmlFor="f-project">Project</label>
        <input
          id="f-project" list="project-list" autoComplete="off" required
          ref={projectRef}
          placeholder="Start typing a repo name"
          value={project}
          onChange={(event) => setProject(event.target.value)}
        />
        <datalist id="project-list">
          {projects.map((p) => <option value={p.name} label={p.path} key={p.path} />)}
        </datalist>

        <label htmlFor="f-label">Label</label>
        <input
          id="f-label" autoComplete="off" required
          placeholder="Password reset"
          maxLength={LABEL_MAX}
          aria-invalid={labelIsBad}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
        />
        {/* What it is called is yours; what git can hold is derived. The
            branch is shown rather than described, so the derivation is not a
            surprise the first time you look at `git branch`. */}
        <p className="field-note" id="f-label-note">
          Call it whatever you would call it out loud.
          {label.trim() !== "" && (
            <> Its branch will be <code>bench/{slugify(label)}-…</code></>
          )}
        </p>

        <label htmlFor="f-role">Role</label>
        <select
          id="f-role"
          value={role}
          onChange={(event) => setRole(asRole(event.target.value))}
        >
          {ROLES.map((option) => (
            <option value={option} key={option}>
              {option[0].toUpperCase() + option.slice(1)}
            </option>
          ))}
        </select>
        <p className="field-note" id="f-role-note">{ROLE_NOTE[role]}</p>

        <label htmlFor="f-model">Model</label>
        {/*
          A button into the same modal the composer opens, not a dropdown.
          There are several hundred models once OpenRouter is in the list, and
          they differ in who bills you and how much they hold - none of which
          fits in an <option>.
        */}
        <button type="button" id="f-model" onClick={() => setModelOpen(true)}>
          {modelLabel(model)}
        </button>
        {/* Why it is on that one, until you say otherwise. A default nobody
            can see the reason for is a default nobody trusts. */}
        {picked === null && (
          <p className="field-note" id="f-model-why">
            {ROLE_MODELS[role].because} Change it here for this one, or in Settings for good.
          </p>
        )}
        {isProxied(model) && (
          <p className="field-note" id="f-model-note">
            Runs through OpenRouter, and is billed there rather than to
            Anthropic. Needs an OpenRouter key in your profile.
          </p>
        )}

        {/* Reasoning effort has its own control inside ModelDialog now - this
            form used to carry a second one, a <select> whose value the
            dialog's onPick silently overwrote whenever it fired. One value,
            one control. */}
        <ModelDialog
          id="f-model-dialog"
          open={modelOpen}
          current={model}
          reasoningEffort={reasoningEffort}
          onClose={() => setModelOpen(false)}
          onPick={(picked, effort) => {
            setPicked(picked);
            if (effort) setReasoningEffort(effort);
          }}
          onNeedKey={onNeedKey && (() => { setModelOpen(false); onNeedKey(); })}
        />

        <div className="check">
          <input
            type="checkbox" id="f-worktree"
            checked={isolated}
            onChange={(event) => setIsolated(event.target.checked)}
          />
          <label htmlFor="f-worktree">Start in a worktree</label>
        </div>
        <p className="field-note" id="f-worktree-note">
          {isolated ? WORKTREE_NOTE.isolated : WORKTREE_NOTE.shared}
        </p>

        {error && <p id="f-error" className="error">{error}</p>}

        <div className="actions">
          <button type="button" id="f-cancel" onClick={onClose}>Cancel</button>
          <button type="submit" id="f-create" disabled={busy}>Create</button>
        </div>
      </form>
    </dialog>
  );
}
