/** Somebody is at work. Three bars out of step with each other - the Bench
 * mark's own figures, moving. */
export function WorkingMark({ size = 14 }: { size?: number }) {
  return (
    <svg
      className="working-mark" width={size} height={size} viewBox="0 0 14 14" fill="currentColor"
      aria-hidden="true" focusable="false"
    >
      <rect x="1.5" y="3" width="2.6" height="8" rx="1.3" />
      <rect x="5.7" y="3" width="2.6" height="8" rx="1.3" />
      <rect x="9.9" y="3" width="2.6" height="8" rx="1.3" />
    </svg>
  );
}
