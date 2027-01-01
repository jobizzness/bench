/** The cockpit in miniature, drawn from whichever theme's variables are in
 * force around it. Decoration to a screen reader: the name beside it is the
 * label. */
export function ThemePreview() {
  return (
    <span className="theme-preview" aria-hidden="true">
      <span className="theme-preview-roster">
        <i data-hue="wants" /><i data-hue="busy" /><i data-hue="broken" /><i />
      </span>
      <span className="theme-preview-stage">
        <b />
        <span className="theme-preview-ask"><i /><em /></span>
        <i /><i />
      </span>
    </span>
  );
}
