import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { endpoint, isRemote, postJson, routeSession } from "../api.js";
import { randomId } from "../uuid.js";
import { isProxied } from "../../shared/models.js";
import { tap, tapBurst, tapFailed } from "../haptics.js";
import { launchSendMark, launchSendMarkBurst } from "./flySendMark.js";
import { useSendBurst } from "./useSendBurst.js";
import { useAttachments } from "./useAttachments.js";
import { shouldAskForServer } from "../endpoint.js";
import { answersFor } from "../../shared/decisions.js";
import { projectName } from "../format.js";
import { intakePayload, pickOption, sendBar } from "../intake.js";
import type { ArtifactRef } from "./ArtifactCard.js";
import { ArtifactDialog } from "./ArtifactDialog.js";
import { useReadReports } from "./useReadReports.js";
import { ReadReportCard } from "./ReadReportCard.js";
import { Composer } from "./Composer.js";
import { DecisionPanel, isIntake } from "./DecisionPanel.js";
import { DecisionSheet } from "./DecisionSheet.js";
import { DispatchModal } from "./DispatchModal.js";
import { Gear } from "./Gear.js";
import { GithubDrawer } from "./GithubDrawer.js";
import { IntakeCard } from "./IntakeCard.js";
import { IntakeSheet } from "./IntakeSheet.js";
import { BrainMark } from "./BrainMark.js";
import { Mark } from "./Mark.js";
import { Finder } from "./Finder.js";
import { Nav, type View } from "./Nav.js";
import { Now } from "./Now.js";
import { PlusMark } from "./PlusMark.js";
import { Workstations } from "./Workstations.js";
import { useBump } from "./useBump.js";
import { useFinder } from "./useFinder.js";
import { Offline } from "./Offline.js";
import { ServerSetup } from "./ServerSetup.js";
import { SignIn } from "./SignIn.js";
import { useFirebaseUser } from "./useFirebaseUser.js";
import { NewSessionDialog } from "./NewSessionDialog.js";
import type { PendingMessage } from "./PendingEntry.js";
import { Queue } from "./Queue.js";
import { Progress } from "./Progress.js";
import { ProfileDialog } from "./ProfileDialog.js";
import { Roster } from "./Roster.js";
import { SettingsDialog } from "./SettingsDialog.js";
import { ModelDialog } from "./ModelDialog.js";
import { StageHead } from "./StageHead.js";
import { StaleLink } from "./StaleLink.js";
import { Thread } from "./Thread.js";
import { Working } from "./Working.js";
import { BenchProvider } from "./context.js";
import { useCloseSpecialist } from "./useCloseSpecialist.js";
import { useDocumentTitle } from "./useDocumentTitle.js";
import { useDecision } from "./useDecision.js";
import { useGithub } from "./useGithub.js";
import { useQueue } from "./useQueue.js";
import { useSessionPlan } from "./useSessionPlan.js";
import { useDecisionKeys } from "./useDecisionKeys.js";
import { useHandoff } from "./useHandoff.js";
import { usePhoneLanding } from "./usePhoneLanding.js";
import { RosterHandle } from "./RosterHandle.js";
import { useRoster } from "./useRoster.js";
import { useRosterWidth } from "./useRosterWidth.js";
import { useRosterTucked } from "./useRosterTucked.js";
import { PaneMark } from "./PaneMark.js";
import { useSelfUpdate } from "./useSelfUpdate.js";
import { useSelection } from "./useSelection.js";
import { threadSignature, useThread } from "./useThread.js";
import { useHiddenProjects } from "../hidden.js";
import { isWaiting } from "../waiting.js";
import { shortName } from "../workstations.js";
import { useVisualViewportHeight } from "./useVisualViewportHeight.js";
import { refreshPush } from "../push.js";

/**
 * The whole cockpit. It owns the four things every screen reads — who exists,
 * who is selected, what they have said, and what they are waiting on — and
 * nothing else. Everything below is given what it needs and decides only how
 * to draw it.
 */
export function App() {
  const { selectedId, select: rawSelect, workstations: onWorkstations, openWorkstations } = useSelection();
  // Below the width breakpoint the composer has to survive a soft keyboard
  // that `100dvh` alone does not always account for - see the hook's own
  // comment and `#app` in styles.css.
  useVisualViewportHeight();
  // How wide the developer has left the roster, in this browser (#145) -
  // inert below the same breakpoint `useVisualViewportHeight` above cares
  // about, for the same reason: there is no second pane to divide there.
  const rosterWidth = useRosterWidth();
  // Whether the developer has put the roster away. Remembered at every
  // width but only ever acted on above the breakpoint, where there is a
  // second pane to give the room to.
  const rosterTucked = useRosterTucked();
  const tucked = rosterTucked.tucked && !rosterWidth.narrow;
  const { rows, live, workstations, wakingMachines, degradedMachines, activeMachineName, newIds, pinnedKeyNotice, selfUpdate } =
    useRoster(selectedId);
  const self = useSelfUpdate(selfUpdate, rows);
  const row = rows.find((r) => r.id === selectedId) ?? null;

  // Below the breakpoint, which of the phone's two panes is in front of the
  // developer - a decision sheet floats over either one rather than being a
  // third (#90). Ignored above it: every rule that reads `effectivePane`
  // lives inside the mobile media query. `select` is reassigned to the
  // wrapped version once here, rather than at every call site below, so the
  // rest of this file reads exactly as it did before this hook existed.
  const landing = usePhoneLanding(rows, selectedId, rawSelect);
  const select = landing.select;

  const { entries, reload, threadUnreachable, loading: threadLoading, newSeqs } = useThread(selectedId, threadSignature(row));
  const decisionState = useDecision(row);
  const { decision, answers, setAnswers, choice, setChoice, focus, setFocus, dismiss } = decisionState;

  const [text, setText] = useState("");
  const {
    attachments,
    uploads,
    files,
    uploading,
    removeUpload,
    error: attachmentError,
    addFiles,
    removeAttachment,
    clearAttachments,
    restoreIfEmpty: restoreAttachmentsIfEmpty,
  } = useAttachments(selectedId);
  // A plain message on screen before the daemon has answered for it - see
  // `submit()` below (#86). Keyed locally, never by a real `seq`, and one
  // list across every specialist rather than one per row - `pendingForRow`
  // is what keeps a message sent to one from showing up in another's thread
  // while it is still in flight.
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const pendingForRow = useMemo(
    () => pending.filter((message) => message.sessionId === selectedId),
    [pending, selectedId],
  );
  // What the send control shows - idle by default, "sending" for the length
  // of whichever POST is currently in flight (optimistic or not), "failed"
  // for a beat after one comes back bad. Purely visual: nothing here gates
  // whether the next message can be typed or sent.
  const [sendState, setSendState] = useState<"idle" | "sending" | "failed">("idle");
  const sendStateReset = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A burst of sends gets its own feedback - the plane and the glow (#103).
  // Owned here, not in Composer, because the send moment this reads from
  // lives in `submit()` below.
  const burst = useSendBurst();
  // Held long enough to read, then back to idle on its own - the same
  // "failed" is not a permanent mark, someone is going to try again in a
  // few seconds either way.
  const failSend = useCallback(() => {
    setSendState("failed");
    if (sendStateReset.current) clearTimeout(sendStateReset.current);
    sendStateReset.current = setTimeout(() => setSendState("idle"), 2400);
  }, []);
  useEffect(() => () => { if (sendStateReset.current) clearTimeout(sendStateReset.current); }, []);
  // The intake's own box, kept apart from the composer's: one is an answer,
  // the other is a message, and they are sent to different places.
  const [note, setNote] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [artifact, setArtifactState] = useState<ArtifactRef | null>(null);
  // Whose report it is, when it was opened from the home screen and nobody
  // is on the stage to say so.
  const [reportOf, setReportOf] = useState<string | null>(null);
  const finder = useFinder(selectedId);
  const readReports = useReadReports();
  const [creating, setCreating] = useState(false);
  // Which machine New was asked for on - null is "you decide".
  const [newOn, setNewOn] = useState<string | null>(null);
  const [newIn, setNewIn] = useState("");
  const openNew = (on: string | null = null, project = "") => { setNewOn(on); setNewIn(project); setCreating(true); };
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [githubOpen, setGithubOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  // A copy of the cockpit on static hosting opens knowing nothing about any
  // daemon, and usually has to ask - unless it is signed into Firebase, in
  // which case it is not lost, it is a phone. Starts closed rather than
  // guessing: whether to open it, and to which screen, waits for
  // `firebaseUser.loading` to resolve, in the effect below.
  const [setupOpen, setSetupOpen] = useState(false);
  // Overrides the sign-in screen for someone who meant to type an address -
  // "point at a daemon directly" is a fallback, not a dead end either way.
  const [wantsAddress, setWantsAddress] = useState(false);
  const firebaseUser = useFirebaseUser();
  // A device that switched push on keeps its FCM token current - see push.ts.
  useEffect(() => { if (firebaseUser.user) void refreshPush(); }, [firebaseUser.user?.uid]);
  const everConnected = useRef(false);
  const hiddenProjects = useHiddenProjects();
  const input = useRef<HTMLTextAreaElement>(null);
  const note$ = useRef<HTMLTextAreaElement>(null);

  // Closing the one you were reading leaves the stage pointing at nothing.
  const closeSpecialist = useCloseSpecialist(
    useCallback((id: string) => { if (id === selectedId) select(null); }, [selectedId, select]),
  );
  // A tab per specialist is the normal way to use this, so the strip has to
  // be able to tell them apart - and say which of them has started wanting you.
  useDocumentTitle(rows, selectedId);

  const state = useMemo(
    () => ({ rows, selectedId, live, justAnswered: landing.justAnswered, newIds, workstations, query: finder.query, aimedId: finder.aimedId }),
    [rows, selectedId, live, landing.justAnswered, newIds, workstations, finder.query, finder.aimedId],
  );
  const actions = useMemo(() => ({ select, closeSpecialist }), [select, closeSpecialist]);

  // Fetched only while the drawer is up: it is something you reach for, not a
  // panel that lives on screen.
  const github = useGithub(selectedId, githubOpen);

  // What fills the stage. The home screen is a desktop one: on a phone,
  // nothing selected is the roster, which has the queue at the top of it.
  const view: View = selectedId !== null ? "specialist" : onWorkstations ? "workstations" : "now";
  const home = view === "now" && !rosterWidth.narrow;

  // Every decision waiting on the developer, across every project. Fetched
  // only while something is showing them: the queue, or the home screen.
  const queue = useQueue(rows, queueOpen || home);
  const waiting = rows.filter(isWaiting).length;
  const bump = useBump(landing.waitingCount, rows.length > 0);

  // Fetched once here and given to both the checklist and the working strip,
  // which draws a bar from it - two pollers on one file would drift.
  const steps = useSessionPlan(selectedId, row?.status === "working");

  useEffect(() => { if (live === true) everConnected.current = true; }, [live]);

  // A specialist handing work to a tab it just opened does it while you are
  // reading that specialist, so that is where the hand-off is put in front of
  // you - not only on the new tab, which nobody would think to click.
  const handoff = useHandoff(rows, selectedId);

  // Silence from a daemon that has answered before is a restart, and the
  // banner says so. Silence from one that has never answered is usually the
  // wrong address - and the address is only ours to correct when somebody
  // typed it in the first place.
  useEffect(() => {
    if (firebaseUser.loading) return;
    const ask = shouldAskForServer({
      known: endpoint() !== null,
      live,
      everConnected: everConnected.current,
      remote: isRemote(),
      signedIn: firebaseUser.user !== null,
    });
    if (ask) setSetupOpen(true);
  }, [live, firebaseUser.loading, firebaseUser.user]);

  // Where the installed app's one shortcut lands. The hash is cleared as it
  // is read, so reloading the page you were left on does not reopen it.
  useEffect(() => {
    if (location.hash !== "#queue") return;
    history.replaceState(null, "", location.pathname + location.search);
    setQueueOpen(true);
  }, []);

  const intake = isIntake(decision);
  const bar = decision && intake ? sendBar(decision, answers) : null;

  // An intake wants the whole page - its brief rewrites itself as you
  // answer, which does not fit the decision sheet's single column - so it
  // is handed to the ordinary stage instead, the same way Queue.tsx already
  // hands one over rather than answering it in place. usePhoneLanding
  // decides everything else about whether a sheet is eligible without
  // knowing what kind of decision it found; these are the overrides on top
  // of it.
  //
  // A tab held on a hand-off is the other one. It wants the developer as
  // much as an unanswered decision does, so the phone lands on it too (#75) -
  // but it has no report and no decision, and the decision sheet is built
  // out of both. What it needs is the dispatch modal, and that opens over
  // the ordinary stage.
  const heldForDispatch = row?.status === "awaiting_dispatch";
  const decisionSheetOpen = landing.sheetEligible && !intake && !heldForDispatch;
  // `landing.pane` reads "roster" for both "nothing selected" and "a waiting
  // row is selected, its sheet floating over the roster" - the second only
  // holds while the sheet is actually the thing showing. An intake or a
  // hand-off has already turned that sheet off above; the stage is what is
  // left to show for either, the same way it always was.
  const effectivePane = view === "workstations"
    || (landing.pane === "roster" && selectedId !== null && (intake || heldForDispatch))
    ? "stage"
    : landing.pane;

  // A decision is answered after its report is read, not before. Nothing
  // opens by itself any more: until the latest report has been opened, the
  // composer offers the report rather than its options (ReadReportCard), and
  // the questions of an intake open when the report it belongs to is closed.
  const latestSeq = row?.latestReportSeq ?? null;
  const reportUnread = decision !== null && row !== null && latestSeq !== null
    && !readReports.isRead(row.id, latestSeq);
  const openLatestReport = () => {
    if (!row || latestSeq === null || !decision) return;
    setArtifact({ label: "report", title: decision.title, seq: latestSeq, file: "report.html" });
  };
  function setArtifact(next: ArtifactRef | null) {
    if (next && row && next.file === "report.html") readReports.markRead(row.id, next.seq);
    setArtifactState(next);
  }
  // The phone's decision sheet shows the report itself, above its options -
  // being in front of it is reading it.
  useEffect(() => {
    if (decisionSheetOpen && row && latestSeq !== null) readReports.markRead(row.id, latestSeq);
  }, [decisionSheetOpen, row?.id, latestSeq]);
  const closeArtifact = () => {
    const closing = artifact;
    setArtifactState(null);
    setReportOf(null);
    // Read the report, closed it: the intake it came with is next.
    if (closing && intake && closing.file === "report.html" && closing.seq === latestSeq) setSheetOpen(true);
  };

  /** The sheet's send. Answers plus whatever was written under them. */
  async function answerIntake() {
    if (!row || !decision || !bar || bar.blocked) return;
    if (!row.machine) routeSession(row.id, null);
    setError(null);

    await postJson(`/api/sessions/${row.id}/answer`, {
      answers: intakePayload(decision, answers),
      text: note.trim(),
    });
    dismiss();
    setSheetOpen(false);
    setNote("");
    await reload();
  }

  async function submit() {
    if (!row) return;
    if (!row.machine) routeSession(row.id, null);
    const said = text.trim();
    setError(null);

    // If on a proxied model and there are attachments, prompt the user to switch to a Claude model.
    if (isProxied(row.model) && attachments.length > 0) {
      if (confirm("This specialist runs on a proxied model, which cannot accept images.\n\nWould you like to switch to a Claude model?")) {
        setModelOpen(true);
      }
      return;
    }

    // An intake is answered in its own sheet, so the composer beneath it is
    // what it always was: a way to say something to the specialist. This
    // path is unchanged by #86 - a decision is one thing being resolved, not
    // a message joining a conversation, and dismissing it early would leave
    // the footer showing options that had, from the daemon's side, already
    // been overtaken.
    if (decision && !intake) {
      if (!choice && said === "" && attachments.length === 0) return;
      setSendState("sending");
      // The same physical action the decision sheet already acknowledges
      // (DecisionSheet.tsx's own `send`) - fired now, at the tap, not after
      // the round trip, which is exactly the gap #95 closes.
      tap();
      if (uploading) { setError("Wait for the files to finish uploading."); return; }
      const res = await postJson(`/api/sessions/${row.id}/answer`, { optionId: choice, text: said, images: attachments, files });
      if (!res.ok) {
        setError((await res.json()).error ?? "could not send");
        failSend();
        tapFailed();
        return;
      }
      dismiss();
      setSendState("idle");
      setText("");
      clearAttachments();
      await reload();
      return;
    }

    if (said === "" && attachments.length === 0 && files.length === 0) return;
    if (uploading) { setError("Wait for the files to finish uploading."); return; }

    // Optimistic (#86): the whole of "takes too long" was two round trips -
    // the POST, then a full thread refetch - before anything on screen
    // moved, over a relay where each one can be seconds. Clearing the box
    // and putting the message in the thread happen here, before either
    // trip; the POST and the reload that confirms it both happen behind
    // that, in the background.
    const id = `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    // Minted once per typed message and carried in the POST body (#160) - so
    // whatever resends that exact body, below this function and without
    // calling it again, resends the same id, and the daemon can tell a
    // repeat from a second message that happens to read the same.
    const messageId = randomId();
    const sentText = said;
    const sentImages = attachments;
    const sentUploads = uploads;
    const sentFiles = files;
    setText("");
    clearAttachments();
    setPending((current) => [
      ...current,
      { id, sessionId: row.id, text: sentText, images: sentImages, files: sentFiles, at: new Date().toISOString() },
    ]);
    setSendState("sending");
    // Acknowledges the tap itself, same as the decision sheet's answer
    // already does (#95) - sending a message from the composer used to be
    // the one decisive action in this app that stayed silent.
    tap();
    // The plane and the glow (#103) - both synchronous, nothing here awaits,
    // same as everything else in this block (#86). Every send gets its own
    // plane; a burst at its loudest gets two more, staggered, and - once,
    // on the send that first got it there, never again while it stays
    // there - a third haptic.
    const { level: burstLevel, justReachedMax } = burst.record();
    if (burstLevel === 3) launchSendMarkBurst(); else launchSendMark();
    if (justReachedMax) tapBurst();

    const giveUp = (message: string) => {
      // Restore what was typed rather than swallow it (#60's precedent) -
      // but only into a box nobody has since started a new draft in.
      // Typing something else while this one was in flight is the
      // developer moving on; putting the failed text back over it would be
      // the one thing worse than the failure itself. Read through the
      // updater rather than the `text`/`attachments` this closure caught at
      // call time, which is stale by now - the same reason a plain
      // `attachments.length` check would be wrong here.
      setPending((current) => current.filter((p) => p.id !== id));
      setText((current) => (current.trim() === "" ? sentText : current));
      restoreAttachmentsIfEmpty(sentImages, sentUploads);
      setError(message);
      failSend();
      // A failure must not feel like the send it is not - see haptics.ts.
      tapFailed();
    };

    let res: Response;
    try {
      res = await postJson(`/api/sessions/${row.id}/message`, { text: sentText, images: sentImages, files: sentFiles, messageId });
    } catch {
      giveUp("Didn't send. Check the connection and try again.");
      return;
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      giveUp(body.error ?? "could not send");
      return;
    }

    await reload();
    setPending((current) => current.filter((p) => p.id !== id));
    setSendState("idle");
  }

  useDecisionKeys({
    // With the intake sheet closed, 1-9 would be changing answers nobody can
    // see. The keys belong to whatever is actually in front of you - and
    // while the decision sheet is open that is its own choice/text state,
    // not this one, even though the stage underneath is still holding the
    // same decision.
    decision: (intake && !sheetOpen) || decisionSheetOpen || reportUnread ? null : decision,
    answers,
    focus,
    setFocus,
    pick: (questionId, optionId) => {
      const question = decision?.questions.find((q) => q.id === questionId);
      if (question) setAnswers(pickOption(answers, question, optionId));
    },
    choose: setChoice,
    // Enter means the same thing it always did; where it lands now depends on
    // which of the two is in front of you.
    submit: () => void (intake ? answerIntake() : submit()),
    typeInstead: () => (intake ? note$.current : input.current)?.focus(),
  });

  // A specialist that has never been prompted is waiting to be told what it
  // is for. That question used to be asked before it existed.
  const placeholder = decision && !intake
    ? "Or type an answer"
    // Not while the thread simply failed to arrive, or has not loaded yet:
    // asking what a specialist is for, mid-conversation, is the same lie the
    // empty thread told (#62, and the loading case #80 - the read this reads
    // off of is the one the skeleton in `Thread.tsx` is standing in for).
    : row && entries.length === 0 && !threadUnreachable && !threadLoading
      ? "What should this specialist do?"
      : "Message this specialist";

  // While the intake is a sheet, the composer under it is an ordinary message
  // box and says so - the keys that drive the questionnaire are described in
  // the sheet, where the questions are.
  const hint = decision && !intake
    ? (answersFor(decision).length > 0 ? "options" as const : "reply" as const)
    : row && (row.status === "working" || row.status === "provisioning")
      ? "working" as const
      : "none" as const;

  return (
    <BenchProvider state={state} actions={actions}>
      <StaleLink />
      {/* One or the other: a refused socket is a stale link, and saying both
          would be describing the same silence twice. */}
      <Offline
        shown={live === false && !setupOpen}
        onChangeServer={isRemote() ? () => setSetupOpen(true) : null}
      />

      {/* Which pane is full-width below the breakpoint. Above it every rule
          that reads this ignores the value entirely; below it, "roster" and
          "stage" are the only two values it ever takes (see
          `usePhoneLanding.ts`) - a decision sheet floats over whichever one
          is showing rather than being a third (#90). */}
      <main id="app" data-pane={effectivePane} data-view={view} data-roster={tucked ? "tucked" : undefined}>
        {/* All that is left of the roster while it is tucked away: the mark,
            at the edge. Hovering it slides the roster in over the stage (a
            sibling rule in styles.css, so it has to come before #roster);
            clicking it brings the roster back for good. */}
        {tucked && (
          <button
            id="roster-peek"
            type="button"
            aria-label="Show projects"
            title="Show projects — click to keep them open"
            onClick={rosterTucked.toggle}
          >
            <Mark />
          </button>
        )}
        <aside id="roster">
          <header>
            {/* Keyed on the count going up: the standing figure hops when
                somebody new wants you, and only then. */}
            <h1><span key={bump} className="mark-hop" data-bumped={bump > 0}><Mark /></span><span>Bench</span></h1>
            <div className="header-actions">
              {/* Only when there is something in it. A queue that says zero
                  is a button that has to be read before it can be ignored. */}
              {waiting > 0 && (
                <button
                  id="open-queue"
                  type="button"
                  title={`${waiting} waiting on you`}
                  aria-label={`${waiting} waiting on you`}
                  onClick={() => setQueueOpen(true)}
                >
                  <BrainMark />
                  <span id="queue-badge">{waiting}</span>
                </button>
              )}
              <button id="new-session" type="button" onClick={() => openNew()}><PlusMark />New</button>
              {!rosterWidth.narrow && (
                <button
                  id="roster-toggle"
                  type="button"
                  aria-pressed={tucked}
                  aria-label={tucked ? "Keep projects open" : "Hide projects"}
                  title={tucked ? "Keep projects open" : "Hide projects — hover the mark to bring them back"}
                  onClick={rosterTucked.toggle}
                >
                  <PaneMark />
                </button>
              )}
              <button id="open-profile" type="button" aria-label="Profile" title={firebaseUser.user?.email ?? "Sign in"} onClick={() => setProfileOpen(true)}>
                {firebaseUser.user?.email?.slice(0, 1).toUpperCase() ?? <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>}
              </button>
            </div>
          </header>
          <Nav
            view={view}
            waiting={landing.waitingCount}
            bump={bump}
            awake={workstations.filter((station) => station.state !== "asleep").length}
            onNow={() => select(null)}
            onWorkstations={openWorkstations}
          />

          <Finder finder={finder} />

          {/* `data-settled` plays a one-shot settle (#93) the instant
              `advance` finds nothing left waiting - never on mount, since
              `justCleared` only ever flips true from inside that crossing.
              See usePhoneLanding.ts and the `#roster-list[data-settled]`
              rule in styles.css. */}
          <ul id="roster-list" data-settled={landing.justCleared} data-narrowed={finder.narrowed}>
            <Roster finder={finder} onNew={(project) => openNew(null, project)} />
          </ul>

          {/* A remote machine that is running but has not mirrored anything
              for this viewer yet - idling can take up to a minute to notice
              a new one. Said plainly rather than left as an empty roster
              that looks the same as nothing being broadcast there. */}
          {wakingMachines.length > 0 && (
            <p id="waking-machines" className="field-note">
              Waking {wakingMachines.map((m) => shortName(m.name)).join(", ")}…
            </p>
          )}

          {/* A machine quietly slowing its own mirror down near the daily
              write ceiling - said plainly rather than left to be noticed as
              staleness with no explanation. See "The write budget" in the
              design. */}
          {degradedMachines.length > 0 && (
            <p id="degraded-machines" className="field-note">
              {degradedMachines.map((m) => shortName(m.name)).join(", ")} {degradedMachines.length === 1 ? "is" : "are"}{" "}
              near today's Firestore limit and updating more slowly.
            </p>
          )}

          {/* The developer pinned a credential and it is not the one
              running - said here, unprompted, rather than left for the
              Profile dialog to reveal only to whoever thinks to open it. */}
          {pinnedKeyNotice !== null && (
            <p id="pinned-key-notice" className="field-note">{pinnedKeyNotice}</p>
          )}

          {/* Why the update button is absent, or why it is not the button
              you would expect - a dirty tree, a diverged branch, a watcher
              that could not reach origin (#146). Said unprompted, the same
              rule `pinnedKeyNotice` above follows. */}
          {self.fieldNote !== null && (
            <p id="self-update-notice" className="field-note">{self.fieldNote}</p>
          )}

          {/* At the foot of the pane, where settings live in everything else.
              It is not something you reach for while working, and the header
              is for what you do reach for. */}
          <footer id="roster-foot">
            <button
              id="open-settings"
              type="button"
              title={hiddenProjects.size > 0
                ? `Settings, and ${hiddenProjects.size} hidden project${hiddenProjects.size === 1 ? "" : "s"}`
                : "House rules, models, connections and appearance"}
              onClick={() => setSettingsOpen(true)}
            >
              <Gear />
              <span>Settings</span>
              {/* Said here rather than in a control of its own: a roster
                  missing a project has to explain itself, and this is the
                  door to putting it back. */}
              {hiddenProjects.size > 0 && (
                <span id="hidden-count">{hiddenProjects.size} hidden</span>
              )}
            </button>
          </footer>
        </aside>

        {/* Absolutely positioned over #roster's own border-right (see
            styles.css), not a grid track of its own - so it never disturbs
            the two-column grid `--roster-width` drives. Not rendered at all
            below the phone breakpoint, where that grid does not exist, nor
            while the roster is tucked away and has no border to drag. */}
        {!rosterWidth.narrow && !tucked && (
          <RosterHandle width={rosterWidth.width} setWidth={rosterWidth.setWidth} reset={rosterWidth.reset} />
        )}

        <section id="stage">
          {view === "workstations" && (
            <Workstations
              onNewOn={openNew}
              signedIn={firebaseUser.loading || firebaseUser.user !== null}
              onSignIn={() => setProfileOpen(true)}
              onBack={() => select(null)}
            />
          )}
          {home && (
            <Now
              items={queue}
              isRead={(r) => r.latestReportSeq === null || readReports.isRead(r.id, r.latestReportSeq)}
              onNew={() => openNew()}
              onAnswered={landing.markAnswered}
              onReport={({ row: from, decision: about }) => {
                if (from.latestReportSeq === null) return;
                readReports.markRead(from.id, from.latestReportSeq);
                setReportOf(from.id);
                setArtifactState({ label: "report", title: about?.title ?? from.label, seq: from.latestReportSeq, file: "report.html" });
              }}
            />
          )}
          {view === "specialist" && (<>
          <StageHead onGithub={() => setGithubOpen(true)} self={self} />
          {/* Where it has got to comes before what was said about it: the
              checklist is the answer to the question you opened this for. */}
          {/* An intake no longer competes for this room, so only a decision
              still drawn in the footer hides the checklist. */}
          <Progress decisionShowing={row !== null && isWaiting(row) && !intake} steps={steps} />
          <Thread
            entries={entries}
            sessionId={selectedId}
            hasRows={rows.length > 0}
            onOpen={setArtifact}
            unreachable={threadUnreachable}
            loading={threadLoading}
            pending={pendingForRow}
            newSeqs={newSeqs}
          />
          <Working steps={steps} />

          <footer id="composer">
            {/* An intake is a sheet; what stays down here is the door back to
                it. Everything smaller is still answered in place. */}
            {decision && reportUnread && !decisionSheetOpen && (
              <ReadReportCard title={decision.title} onOpen={openLatestReport} />
            )}
            {decision && intake && bar && !reportUnread && (
              <IntakeCard decision={decision} send={bar} onOpen={() => setSheetOpen(true)} />
            )}
            {/* Not shown while the decision sheet owns this same decision -
                it sits over this same stage now rather than hiding it (#90),
                but rendering a second, fully wired copy of the options
                underneath is the kind of thing that only looks harmless
                until something reaches it - a focus ring, a keyboard
                shortcut, a test. */}
            {decision && !intake && !decisionSheetOpen && !reportUnread && (
              <DecisionPanel
                decision={decision}
                answers={answers}
                setAnswers={setAnswers}
                focus={focus}
                setFocus={setFocus}
                choice={choice}
                setChoice={setChoice}
              />
            )}
            <Composer
              text={text}
              setText={setText}
              onSubmit={() => void submit()}
              disabled={!row}
              placeholder={placeholder}
              hint={hint}
              optionCount={decision ? answersFor(decision).length : 0}
              send={null}
              inputRef={input}
              error={error}
              model={row?.model}
              answeredBy={row?.answeredBy}
              onChangeModel={() => setModelOpen(true)}
              project={row?.project}
              attachments={attachments}
              uploads={uploads}
              removeUpload={removeUpload}
              addFiles={addFiles}
              removeAttachment={removeAttachment}
              attachmentError={attachmentError}
              sendState={sendState}
              burstLevel={burst.level}
            />
          </footer>
          </>)}
        </section>
      </main>

      {/* Always mounted, open or not - a dismissed decision keeps its choice
          and typed text for the session, which a component that unmounted
          on close could not do (#90, see DecisionSheet.tsx's own comment).
          A sibling of #app, not a child of it: it floats over the roster or
          the stage, whichever is showing, rather than hiding either. */}
      <DecisionSheet
        open={decisionSheetOpen}
        row={row}
        decision={decision}
        decisionSettled={decisionState.settled}
        waitingCount={landing.waitingInProject}
        onAnswering={() => { if (row) landing.markAnswered(row); }}
        onAnswered={() => { if (row) landing.advance(row); dismiss(); }}
        onClose={landing.browseRoster}
      />

      <ArtifactDialog
        open={artifact}
        sessionId={reportOf ?? selectedId}
        onClose={closeArtifact}
        onReviewing={select}
      />
      {decision && intake && bar && (
        <IntakeSheet
          open={sheetOpen}
          decision={decision}
          answers={answers}
          setAnswers={setAnswers}
          focus={focus}
          setFocus={setFocus}
          note={note}
          setNote={setNote}
          noteRef={note$}
          send={bar}
          onSend={() => void answerIntake()}
          onClose={() => setSheetOpen(false)}
        />
      )}
      <GithubDrawer
        open={githubOpen}
        list={github}
        project={row ? projectName(row.project) : null}
        onClose={() => setGithubOpen(false)}
      />
      <Queue
        // The home screen reads the same list; a shut dialog should hold none.
        items={queueOpen ? queue : []}
        open={queueOpen}
        onClose={() => setQueueOpen(false)}
        onOpenSpecialist={select}
      />
      <NewSessionDialog
        open={creating}
        on={newOn}
        project={newIn}
        onClose={() => setCreating(false)}
        onNeedKey={() => { setCreating(false); setSettingsOpen(true); }}
      />
      {/* No endpoint, nobody signed in: sign-in is the front door, not this.
          "Where is Bench running?" is what someone reaches for on purpose,
          via the link below - see "The phone's first screen is sign-in" in
          the design. */}
      {setupOpen && endpoint() === null && firebaseUser.user === null && !wantsAddress
        ? (
          <SignIn
            busy={false}
            error={firebaseUser.error}
            onSignIn={() => void firebaseUser.signIn()}
            onUseAddressInstead={() => setWantsAddress(true)}
          />
        )
        : (
          <ServerSetup
            open={setupOpen}
            // Nothing to go back to only when none of the three ways out of
            // this screen apply: no known daemon, nobody signed in, and this
            // was not reached by deliberately asking for it from `SignIn` -
            // which is exactly when `SignIn` would be showing instead of this.
            onClose={endpoint() === null && firebaseUser.user === null && !wantsAddress
              ? null
              : () => { setSetupOpen(false); setWantsAddress(false); }}
          />
        )}
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} activeMachineName={activeMachineName} />
      <ProfileDialog open={profileOpen} user={firebaseUser.user} onClose={() => setProfileOpen(false)} onSignIn={firebaseUser.signIn} />

      {/* Only ever for a specialist that exists. The roster carries the new
          model back, so nothing is held here that the daemon has not agreed
          to. */}
      {row && (
        <ModelDialog
          open={modelOpen}
          current={row.model ?? ""}
          sessionId={row.id}
          reasoningEffort={row.reasoningEffort}
          onClose={() => setModelOpen(false)}
          onNeedKey={() => { setModelOpen(false); setSettingsOpen(true); }}
        />
      )}
      <DispatchModal
        open={handoff.open}
        row={handoff.held}
        onClose={handoff.close}
        // The hand-off stays up underneath: adding a key is an errand, and
        // what you were doing when you left for it is still what you came
        // here to do.
        onNeedKey={() => setSettingsOpen(true)}
      />
    </BenchProvider>
  );
}
