/** Answered. Drawn rather than shown: the stroke runs once, on mount. */
export function TickMark({ size = 18 }: { size?: number }) {
  return (
    <svg
      className="tick-mark" width={size} height={size} viewBox="0 0 18 18" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false"
    >
      <path d="M3.5 9.5 7.2 13 14.5 5" pathLength={1} />
    </svg>
  );
}
