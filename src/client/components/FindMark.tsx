/** A lens. It has a look around when the field is given the caret - see
 * "Finding somebody" in styles.css. */
export function FindMark({ size = 15 }: { size?: number }) {
  return (
    <svg
      className="find-mark" width={size} height={size} viewBox="0 0 16 16" fill="none"
      stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true" focusable="false"
    >
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5 14 14" />
    </svg>
  );
}
