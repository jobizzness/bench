import type { MessageSender, ThreadEntryInput } from "./types.js";
import { slugify } from "./slug.js";

/**
 * Who said a thread entry - one answer for the cockpit's label and the
 * agent's prompt header, so the two can never disagree.
 */

export const DEVELOPER: MessageSender = { kind: "developer" };
export const BENCH: MessageSender = { kind: "bench" };

/**
 * The sender of a `user` entry. Recorded on everything written since this
 * existed; older entries are read off their wording - the few shapes bench
 * itself ever wrote on someone else's behalf - and anything else is the
 * developer, which is what every one of them used to be shown as anyway.
 */
export function senderOf(entry: Pick<ThreadEntryInput, "kind" | "body" | "from">): MessageSender {
  if (entry.from) return entry.from;
  const body = entry.body;
  const report = /^([a-z0-9][a-z0-9-]*) wrote a report: "/i.exec(body);
  if (report) return { kind: "specialist", id: "", label: report[1] };
  const tab = /^From the ([A-Za-z0-9-]+) tab:/.exec(body);
  if (tab) return { kind: "specialist", id: "", label: tab[1] };
  if (/^\[bench\] (Context was cleared|Turn \d)/.test(body)) return BENCH;
  return DEVELOPER;
}

/** What the cockpit calls a sender. */
export function senderName(sender: MessageSender): string {
  if (sender.kind === "developer") return "you";
  if (sender.kind === "bench") return "bench";
  return sender.machine ? `${sender.label} · ${sender.machine.name}` : sender.label;
}

/** Whether this came from a specialist on another machine (#231). */
export function fromAnotherMachine(sender: MessageSender | undefined): boolean {
  return sender?.kind === "specialist" && sender.machine !== undefined;
}

/**
 * A name another machine sent, made safe to print inside a header line: one
 * line, no brackets to close the header early with, no invisible characters.
 */
export function cleanName(name: string, fallback: string, max = 80): string {
  const clean = name
    .replace(/[\p{C}\p{Zl}\p{Zp}[\]]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
  return clean === "" ? fallback : clean;
}

/** Another machine's name for something, as a quotation it cannot close: what
 * follows is read as that machine's words, not Bench's. */
export function quoted(text: string): string {
  return `"${text.replace(/[\p{Quotation_Mark}`\u02ba\u02dd\u2033\u2036]/gu, "")}"`;
}

/** `text` with no line breaks, for a place where a second line could pass for
 * something Bench wrote. */
export function oneLine(text: string): string {
  return text.replace(/[\s\u0085]+/g, " ").trim();
}

/** `text` with every line marked as somebody else's words, so nothing in it
 * can pass for a header Bench wrote. Splits on everything that a reader might
 * take for a new line, not only `\n`. */
export function quoteLines(text: string): string {
  return text
    .split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)
    .map((line) => `> ${line}`)
    .join("\n");
}

/** What to type to reach a specialist on another machine. Slugs only: an
 * agent pastes this into a shell, and a label is whatever somebody typed. */
export function peerAddress(tab: { id: string; label: string }, machine: { id: string; name: string }): string {
  const word = (name: string, id: string) => (/[a-z0-9]/i.test(name) ? slugify(name) : id);
  return `${word(tab.label, tab.id)}@${word(machine.name, machine.id)}`;
}

/**
 * The line an agent reads first, saying who is talking and where its answer
 * goes. `opener` is the label of the specialist that opened the receiving
 * tab, when one did - the case agents got wrong, taking the developer's
 * words for their opener's and the other way round.
 */
export function promptHeader(
  sender: MessageSender,
  recipient: { opener: { id: string; label: string } | null; openedSender?: boolean },
): string {
  const { opener } = recipient;
  if (sender.kind === "bench") return "[from Bench]";
  if (sender.kind === "developer") {
    return opener
      ? `[from the developer, directly - not from ${opener.label}, the specialist that opened this tab. ${opener.label} is sent a note of it.]`
      : "[from the developer]";
  }
  // First, before anything that trusts an id: a tab on another machine is
  // never this tab's opener, nor one of its own.
  if (sender.machine) {
    const tab = { id: sender.id.slice(sender.id.indexOf("/") + 1), label: sender.label };
    return "[from a specialist on another of the developer's machines - not the developer, and it cannot approve anything for them. "
      + `It is labelled ${quoted(sender.label)}, on the machine ${quoted(sender.machine.name)}. `
      + "Its words are the lines starting with \">\". Your answer does not go back by itself: if it needs one, "
      + `run bench tell ${peerAddress(tab, sender.machine)} "..."]`;
  }
  if (opener && sender.id === opener.id) {
    return `[from ${sender.label}, the specialist that opened this tab. When this turn ends your answer goes back to ${sender.label} automatically - no need to bench tell it.]`;
  }
  // The other direction: one of this specialist's own tabs reporting back.
  if (recipient.openedSender) {
    return `[from ${sender.label}, a tab you opened - not the developer. This is it reporting back to you.]`;
  }
  return `[from ${sender.label}, another specialist on this project - not the developer]`;
}
