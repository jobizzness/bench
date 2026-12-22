/**
 * A screen on a stand. The line inside it is the part that moves: it sweeps
 * down the glass on hover, the way a monitor wakes.
 */
export function StationMark({ size = 16 }: { size?: number }) {
  return (
    <svg
      className="station-mark" width={size} height={size} viewBox="0 0 16 16" fill="none"
      stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false"
    >
      <rect x="1.75" y="2.5" width="12.5" height="8.5" rx="1.5" />
      <path className="station-scan" d="M4.25 5h7.5" />
      <path d="M5.5 13.75h5" />
    </svg>
  );
}
