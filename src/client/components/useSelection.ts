import { useCallback, useEffect, useState } from "react";
import { isWorkstationsPath, pathForSession, sessionFromPath, WORKSTATIONS_PATH } from "../route.js";

/**
 * Which specialist is on the stage, kept in the URL.
 *
 * A specialist is a place: a tab per specialist, a reload that lands back
 * where you were, and a back button that means what it looks like it means.
 * The id is read straight from the path rather than waiting for the roster,
 * so the thread starts loading before the socket has said anything.
 */
export function useSelection(): {
  selectedId: string | null;
  /** null deselects — what closing the specialist you were reading does. */
  select: (id: string | null) => void;
  /** Whether the workstations page is in front instead of a specialist or
   * the home screen. A place with a URL, for the same reason a specialist is
   * one: a reload and the back button should both mean what they look like. */
  workstations: boolean;
  openWorkstations: () => void;
} {
  const [selectedId, setSelectedId] = useState<string | null>(
    () => sessionFromPath(location.pathname),
  );
  const [workstations, setWorkstations] = useState(() => isWorkstationsPath(location.pathname));

  useEffect(() => {
    const onPop = () => {
      setSelectedId(sessionFromPath(location.pathname));
      setWorkstations(isWorkstationsPath(location.pathname));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const select = useCallback((id: string | null) => {
    setSelectedId(id);
    setWorkstations(false);
    if (sessionFromPath(location.pathname) !== id || isWorkstationsPath(location.pathname)) {
      history.pushState({ id }, "", pathForSession(id, location.search));
    }
  }, []);

  const openWorkstations = useCallback(() => {
    setSelectedId(null);
    setWorkstations(true);
    if (!isWorkstationsPath(location.pathname)) {
      history.pushState({ workstations: true }, "", `${WORKSTATIONS_PATH}${location.search}`);
    }
  }, []);

  return { selectedId, select, workstations, openWorkstations };
}
