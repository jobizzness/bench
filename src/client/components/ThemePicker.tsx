import { THEMES } from "../../shared/themes.js";
import { setTheme, useTheme } from "../theme.js";
import { ThemePreview } from "./ThemePreview.js";

/**
 * What the cockpit looks like, chosen by looking at it.
 *
 * A dropdown of theme names would be the smaller control and the worse one:
 * the only question anyone is asking here is "what does that one look like",
 * and a word cannot answer it. So each choice is the cockpit in miniature,
 * drawn in its own palette, and picking is recognising rather than reading.
 */
export function ThemePicker() {
  const current = useTheme();

  return (
    <div id="s-theme">
      <div id="s-theme-list">
        {THEMES.map((theme) => (
          <button
            type="button"
            key={theme.id}
            className="s-theme"
            data-theme={theme.id}
            aria-pressed={theme.id === current}
            onClick={() => setTheme(theme.id)}
          >
            <ThemePreview />
            <span className="s-theme-name">{theme.label}</span>
          </button>
        ))}
      </div>

      <p className="setting-note" id="s-theme-note" aria-live="polite">
        {THEMES.find((theme) => theme.id === current)?.note}
      </p>
    </div>
  );
}
