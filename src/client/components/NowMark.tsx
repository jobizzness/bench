/**
 * What needs you, as a short list with something at the top of it.
 *
 * Three lines rather than a house: this screen is a queue, not a homepage.
 * Each line is its own path so they can be drawn one after another when the
 * pointer arrives - see "The nav" in styles.css.
 */
export function NowMark({ size = 16 }: { size?: number }) {
  return (
    <svg
      className="now-mark" width={size} height={size} viewBox="0 0 16 16" fill="none"
      stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true" focusable="false"
    >
      <path d="M2 4h12" pathLength={1} />
      <path d="M2 8h12" pathLength={1} />
      <path d="M2 12h7" pathLength={1} />
    </svg>
  );
}
