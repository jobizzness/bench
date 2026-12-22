import { useState } from "react";
import { postJson } from "../api.js";
import { answersFor } from "../../shared/decisions.js";
import { projectName } from "../format.js";
import { DecisionOptions } from "./DecisionOptions.js";
import { isIntake } from "./DecisionPanel.js";
import { TickMark } from "./TickMark.js";
import { useDecisionList } from "./useDecisionList.js";
import type { Waiting } from "./useQueue.js";

/** Long enough for the tick to be drawn and the card to fold; what follows
 * is the next one opening. Matches `.ask` in styles.css. */
export const LEAVE_MS = 520;

const stillness = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * One thing waiting on you, answered where it stands.
 *
 * Every card is drawn, and one of them is open: the shut ones are a line
 * each, so what is behind this one is visible without competing with it.
 * Its body stays in the page while it is shut - it is what the fold animates
 * - and `inert` keeps it out of the tab order until then.
 */
export function Ask({ item, open, read, onOpen, onReport, onSpecialist, onAnswered }: {
  item: Waiting;
  open: boolean;
  /** Whether its report has been opened. Until it has, the card offers that
   * rather than the answers - the same rule the composer keeps (#195), and
   * this is the easier place to break it. */
  read: boolean;
  onOpen: () => void;
  /** Read the report without leaving the page. */
  onReport: () => void;
  onSpecialist: () => void;
  /** The answer has landed and the card has finished leaving. */
  onAnswered: () => void;
}) {
  const { row, decision } = item;
  const [choice, setChoice] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "leaving">("idle");
  const [error, setError] = useState("");

  // Three things want the specialist's own page rather than a line in a
  // list: a held hand-off, a questionnaire, and a report that did not parse.
  const held = row.status === "awaiting_dispatch";
  const elsewhere = held || decision === null || isIntake(decision);
  const options = elsewhere || !read ? [] : answersFor(decision);
  const ready = choice !== null || text.trim() !== "";

  const send = async () => {
    if (elsewhere || !ready || state !== "idle") return;
    setState("sending");
    setError("");
    try {
      const res = await postJson(`/api/sessions/${row.id}/answer`, { optionId: choice, text: text.trim() });
      if (!res.ok) throw new Error(`answer failed: ${res.status}`);
    } catch {
      // What was picked and typed is untouched, so trying again is one key.
      setState("idle");
      setError("Didn't send. Check the connection and try again.");
      return;
    }
    if (stillness()) { onAnswered(); return; }
    setState("leaving");
    setTimeout(onAnswered, LEAVE_MS);
  };

  useDecisionList({ active: open && !elsewhere && state === "idle", options, onChoose: setChoice, onSend: () => (read ? void send() : onReport()) });

  const title = held
    ? "A message is held for you to dispatch"
    : decision?.title ?? "A report that could not be read";

  return (
    <li className="ask" data-open={open} data-state={state}>
      <button type="button" className="ask-head" aria-expanded={open} onClick={onOpen}>
        <span className="ask-where"><b>{row.label}</b> {projectName(row.project)}</span>
        <span className="ask-title">{title}</span>
        {state === "leaving" && <TickMark />}
      </button>
      <div className="ask-fold" inert={!open}>
        <div className="ask-body">
          {held && row.pendingPrompt && <p className="ask-summary">{row.pendingPrompt}</p>}
          {!held && decision && <p className="ask-summary">{decision.summary}</p>}
          {elsewhere
            ? (
              <div className="ask-foot">
                <button type="button" className="ask-send" onClick={onSpecialist}>
                  {held ? "Read it and dispatch" : decision ? "Answer its questions" : `Open ${row.label}`}
                </button>
              </div>
            )
            : !read
              ? (
              <div className="ask-foot">
                <button type="button" className="ask-send" onClick={onReport}>Read the report</button>
              </div>
            )
            : (
              <div className="ask-answers">
                <DecisionOptions
                  id={`ask-options-${row.id}`} decision={decision} choice={choice}
                  onChoose={(id) => setChoice(choice === id ? null : id)}
                />
                {error && <p className="ask-error" role="alert">{error}</p>}
                <div className="ask-foot">
                  <input
                    className="ask-text" autoComplete="off" value={text}
                    aria-label={`Your answer to ${row.label}`}
                    placeholder={options.length > 0 ? "Or say it in your own words" : "Your answer"}
                    onChange={(event) => setText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      void send();
                    }}
                  />
                  <button type="button" className="ask-send" disabled={!ready || state !== "idle"} onClick={() => void send()}>
                    {state === "sending" ? "Sending" : "Answer"}
                  </button>
                  <button type="button" className="ask-report" onClick={onReport}>Read it again</button>
                </div>
              </div>
            )}
        </div>
      </div>
    </li>
  );
}
