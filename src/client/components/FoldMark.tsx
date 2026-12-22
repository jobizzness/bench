/** Two chevrons that meet when everything is folded and part when it is not. */
export function FoldMark({ size = 14 }: { size?: number }) {
  return (
    <svg
      className="fold-mark" width={size} height={size} viewBox="0 0 14 14" fill="none"
      stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false"
    >
      <path d="M4 5.5 7 2.5l3 3" />
      <path d="M4 8.5l3 3 3-3" />
    </svg>
  );
}
