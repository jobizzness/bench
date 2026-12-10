/**
 * What the composer offers while a decision's report is still unread: the
 * report, not its options. Opening it is what brings the options in.
 */
export function ReadReportCard({ title, onOpen }: { title: string; onOpen: () => void }) {
  return (
    <button type="button" id="read-report-card" onClick={onOpen}>
      <span className="eyebrow">new report</span>
      <span id="read-report-title">{title}</span>
      <span id="read-report-cta">Read it to answer →</span>
    </button>
  );
}
