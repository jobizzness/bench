import { hitIn } from "../find.js";
import { useBenchState } from "./context.js";

/** A name, with the part you typed marked. Plain text when nothing is typed. */
export function Hit({ text }: { text: string }) {
  const { query = "" } = useBenchState();
  const hit = query.trim() === "" ? null : hitIn(text, query);
  if (hit === null) return <>{text}</>;
  return <>{text.slice(0, hit[0])}<mark>{text.slice(...hit)}</mark>{text.slice(hit[1])}</>;
}
