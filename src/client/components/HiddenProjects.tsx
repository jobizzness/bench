import { projectName } from "../format.js";
import { showProject, useHiddenProjects } from "../hidden.js";

/**
 * The projects this browser is keeping out of the roster, and the way back.
 *
 * Hiding has to be reversible somewhere obvious, or it is a way to lose work
 * rather than a way to tidy. Settings is where the reversal lives because it
 * is the one place you can look when the roster is missing something and you
 * cannot remember what.
 */
export function HiddenProjects() {
  const hidden = useHiddenProjects();
  const projects = [...hidden].sort((a, b) => projectName(a).localeCompare(projectName(b)));

  return (
    <div id="s-hidden">
      {projects.length === 0 ? (
        <p className="setting-note" id="s-hidden-none">
          None. To hide one, point at its heading in the list and choose hide.
        </p>
      ) : (
        <ul id="s-hidden-list">
          {projects.map((project) => (
            <li key={project}>
              <span className="s-hidden-name" title={project}>{projectName(project)}</span>
              <button type="button" className="setting-button" onClick={() => showProject(project)}>Show</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
