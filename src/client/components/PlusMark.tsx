/** Something new. Turns a quarter on hover, which lands it back on itself. */
export function PlusMark({ size = 11 }: { size?: number }) {
  return (
    <svg
      className="plus-mark" width={size} height={size} viewBox="0 0 12 12" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" focusable="false"
    >
      <path d="M6 1.5v9M1.5 6h9" />
    </svg>
  );
}
