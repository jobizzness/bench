import { z } from "zod";
import type { Context } from "./context-window.js";
import type { Role } from "./roles.js";

export type SessionStatus =
  | "provisioning"
  | "provisioning_failed"
  | "working"
  | "awaiting_decision"
  /** Another specialist told it to do something, and the message is held
   * for the developer to read before it runs. */
  | "awaiting_dispatch"
  | "crashed"
  | "done";

/**
 * A file a specialist has just written, pushed down `/events` as it happens.
 *
 * Unlike the roster this is not state: it is sent once, to whoever is
 * connected at the time, and never replayed. An editor following along wants
 * the moment; a page that reconnects has not missed anything it could act on.
 *
 * The path is absolute and belongs to the machine the daemon runs on, which
 * is why these are never mirrored to another machine's cockpit.
 */
export interface EditEvent {
  /** The specialist that wrote it. */
  id: string;
  label: string;
  /** The repo it belongs to - not the worktree, which is inside it. */
  project: string;
  /** `Edit`, `MultiEdit`, `Write` or `NotebookEdit`. */
  tool: string;
  path: string;
  /** The first line the edit wrote, for an editor to scroll to. Absent for a
   * `Write` or a `NotebookEdit`, which name no line - see `FileTouch`. */
  wrote?: string;
  at: string;
}

export interface RosterRow {
  id: string;
  label: string;
  /** What kind of agent this is. A name on the roster, nothing more. */
  role: Role;
  /** The branch it is on. Empty until a worktree has been provisioned. */
  branch: string;
  /** False when it works in the project checkout itself, alongside the
   * developer - which is the case worth seeing before you wonder who else
   * has been editing your files. */
  isolated: boolean;
  project: string;
  /**
   * The alias it was created on. Fixed for the life of the specialist - the
   * CLI is holding a conversation started on that model - so it is a fact
   * about the specialist rather than a setting, and worth seeing beside its
   * name when half your bench is deliberately cheap.
   */
  model: string;
  status: SessionStatus;
  detail: string;
  latestReportSeq: number | null;
  /** The report the developer has already answered. A decision is only
   * waiting when the latest report is newer than this. */
  answeredReportSeq: number | null;
  /** When the running turn began, so elapsed can tick client-side. */
  startedAt: string | null;
  /** Rough token estimate for the running turn, from the CLI's own counter. */
  tokens: number;
  /** How full the conversation is, as of its last finished turn. Null until
   * it has taken one. */
  context: Context | null;
  /** The last few things the specialist actually did, oldest first. Derived
   * from tool calls, so unlike a plan it cannot drift from the truth. */
  activity: Array<{ at: string; text: string }>;
  /** What it has cost since it was made. Null until it has finished a turn,
   * and on every specialist that ran before this was recorded. */
  spend: Spend | null;
  /** Which models actually answered the last finished turn, where `model` is
   * a router rather than a model in its own right. Null until a turn has
   * finished, and always null on a model that answers for itself. */
  answeredBy: string[] | null;
  /** The specialist that opened this tab with `bench new`, if one did.
   * Null for a tab the developer opened themselves. Persisted, so a daemon
   * restart keeps the nesting the roster draws from it. */
  createdBy: string | null;
  /** The message an agent told this tab, held back until the developer
   * dispatches it. Null once dispatched, declined, or never held. */
  pendingPrompt: string | null;
  /** Model reasoning/thinking effort level. */
  reasoningEffort?: "none" | "low" | "medium" | "high";
  /**
   * Whether this specialist may be mirrored to Firestore. Off by default -
   * see `docs/superpowers/specs/2026-08-31-bench-over-firestore-design.md`.
   * A specialist that is not broadcast is absent from the mirrored roster
   * entirely, not merely marked; this flag is what the local roster (and the
   * broadcast control on the specialist's own page) still needs to see.
   */
  broadcast: boolean;
  /**
   * Set only on a row the cockpit learned about from another machine's
   * mirror, never on a row from this page's own daemon - see "The merged
   * roster" in the design. Absent means "here", the same as every row has
   * always meant before this existed.
   */
  machine?: {
    id: string;
    name: string;
    /** No fresh heartbeat from that machine's daemon - shown greyed rather
     * than dropped, since knowing a specialist is waiting somewhere asleep is
     * still useful. */
    asleep: boolean;
  };
}

/**
 * What a specialist has run up.
 *
 * Two kinds of money and they must not be added together. A turn that went
 * straight to Anthropic on the machine's login is paid for by a subscription
 * already bought - the figure is what that turn would have cost at list
 * price, which is worth knowing and is not a bill. A turn answered by
 * OpenRouter is money out of the developer's account today.
 */
export interface Spend {
  /** Dollars, at list price for a plan turn and actual for an account one. */
  dollars: number;
  /** How many finished turns are in that figure. */
  turns: number;
  /** Who paid: the subscription, or the OpenRouter balance. */
  billed: "plan" | "account";
}

export const decisionOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  hint: z.string().optional(),
});

/**
 * An intake option carries the agent's own pick. Exactly the questions it
 * cannot guess are left without a default, and those are the only ones that
 * block sending - so "I need to ask you something" stops being all-or-nothing.
 */
export const intakeOptionSchema = decisionOptionSchema.extend({
  default: z.boolean().optional(),
});

export const intakeQuestionSchema = z.object({
  id: z.string().min(1),
  ask: z.string().min(1),
  /** What swings on the answer. Shown under the question, not in a tooltip. */
  why: z.string().optional(),
  /** Low-stakes questions collapse into one line so the shape stays readable. */
  stakes: z.enum(["high", "low"]).default("high"),
  select: z.enum(["one", "many"]).default("one"),
  options: z.array(intakeOptionSchema).min(1),
  allowFreeText: z.boolean().default(true),
});

export const decisionSchema = z
  .object({
    kind: z.enum(["spec_approval", "question", "completion", "intake"]),
    title: z.string().min(1),
    summary: z.string().min(1),
    options: z.array(decisionOptionSchema).default([]),
    /** Only on an intake: every open question at once, not one at a time. */
    questions: z.array(intakeQuestionSchema).default([]),
    /**
     * One sentence describing what the agent will build, with `{questionId}`
     * holes the cockpit fills live from the current answers. It is how the
     * developer reads a consequence rather than a label.
     */
    brief: z.string().optional(),
    allowFreeText: z.boolean().default(true),
  })
  // An intake with nothing to answer is a malformed intake, not an empty one.
  .refine((d) => d.kind !== "intake" || d.questions.length > 0, {
    message: "an intake decision must carry at least one question",
    path: ["questions"],
  });

export type DecisionOption = z.infer<typeof decisionOptionSchema>;
export type IntakeOption = z.infer<typeof intakeOptionSchema>;
export type IntakeQuestion = z.infer<typeof intakeQuestionSchema>;
export type Decision = z.infer<typeof decisionSchema>;

/** One question's answer on its way back to the agent. */
export interface IntakeAnswer {
  questionId: string;
  ask: string;
  labels: string[];
  text?: string;
  /** True when the developer never touched it and the agent's pick stands. */
  defaulted: boolean;
}

/**
 * An image on its way to a specialist, carrying its bytes.
 *
 * This is the wire shape: what the composer posts and what reaches the CLI.
 * It exists only in flight - once stored, the thread holds an
 * {@link AttachmentRef} instead, because base64 in a file that is re-read on
 * every load is a cost paid forever for a picture looked at once.
 */
export interface Attachment {
  /** A MIME type from the accepted set. See `ACCEPTED_MEDIA_TYPES`. */
  mediaType: string;
  /** Base64 payload with no `data:` prefix. */
  data: string;
}

/** A file uploaded to Firebase Storage. Scoped to its owner: the message
 * carries the object's path, never a shareable link, and every read of it -
 * the daemon's download, the cockpit's preview - is signed in as that user
 * and passes storage.rules. */
export interface FileRef {
  name: string;
  /** users/<uid>/attachments/<tab>/<random>/<name> */
  path: string;
  size: number;
  contentType: string;
  /** Only on entries written before files were scoped: a token link. */
  url?: string;
}

/** A stored image, as the thread records it. The bytes are on disk. */
export interface AttachmentRef {
  /** The file's name within the session's images directory. */
  name: string;
  mediaType: string;
}

/**
 * An image that has been written to disk but is still on its way to the CLI.
 *
 * One value serving both readers is deliberate: the thread wants the name and
 * the CLI wants the bytes, and splitting them into two parallel arrays is how
 * they end up out of step with each other.
 */
export interface StoredAttachment extends Attachment, AttachmentRef {}

/**
 * - `user`: a message this specialist was given, by whoever `from` names.
 * - `sent`: a message this specialist gave another tab (`to`).
 * - `note`: something it was told about without being woken - the developer
 *   talking to a tab it opened - delivered with its next prompt.
 */
export type ThreadEntryKind = "user" | "reply" | "report" | "system" | "sent" | "note";

/** Who a message came from. Entries written before this was recorded have
 * none; `senderOf` in `shared/sender.ts` reads one off their wording. */
export type MessageSender =
  | { kind: "developer" }
  /** `machine` is set when it works on another of the developer's machines
   * (#231). Its `id` is then `<machine id>/<tab id>`, so it can never equal
   * the id of a tab on this one. */
  | { kind: "specialist"; id: string; label: string; machine?: { id: string; name: string } }
  | { kind: "bench" };

export interface ThreadEntryInput {
  kind: ThreadEntryKind;
  body: string;
  /** On `user` and `note` entries: who said it. */
  from?: MessageSender;
  /** On `sent` and `note` entries: the tab it was said to. */
  to?: { id: string; label: string };
  /** Set on report entries: the turn whose report.html this refers to. */
  reportSeq?: number;
  /** Set on reply entries the specialist answered with a rendered page. */
  replySeq?: number;
  /** Images the developer attached to this prompt, by reference. */
  images?: AttachmentRef[];
  /** Files attached through Firebase Storage: the link, as shown in the
   * thread. The daemon's own copy is named in the prompt, not here. */
  files?: FileRef[];
}

export interface ThreadEntry extends ThreadEntryInput {
  seq: number;
  at: string;
}
