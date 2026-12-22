import { useEffect } from "react";

/**
 * Read it, press one key - on the home screen, for whichever card is open.
 *
 * Separate from `useDecisionKeys`, which belongs to the one specialist on the
 * stage and knows about intakes and focus. Here there is a list and one
 * bargain: a number picks, Enter sends.
 */
export function useDecisionList({ active, options, onChoose, onSend }: {
  active: boolean;
  options: ReadonlyArray<{ id: string }>;
  onChoose: (id: string) => void;
  onSend: () => void;
}): void {
  useEffect(() => {
    if (!active) return;

    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // A dialog over the page owns the keyboard while it is up.
      if (document.querySelector("dialog[open]")) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select")) return;

      const at = Number(event.key) - 1;
      if (Number.isInteger(at) && at >= 0 && at < options.length) {
        event.preventDefault();
        // Whatever was clicked last still has focus, and the Enter that
        // follows would press it again rather than send this.
        if (target instanceof HTMLElement) target.blur();
        onChoose(options[at].id);
        return;
      }
      if (event.key !== "Enter") return;
      // Enter on some other button is that button being pressed. On an option
      // it is the second half of picking it.
      if (target instanceof HTMLElement && target.closest("button, a, summary, .row") && !target.closest(".option")) return;
      event.preventDefault();
      onSend();
    };

    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // No dependency array, as in Queue.tsx: a stale closure here is a key
    // that quietly answers the wrong thing.
  });
}
