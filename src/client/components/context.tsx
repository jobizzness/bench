import { createContext, useContext, type ReactNode } from "react";
import type { RosterRow } from "../../shared/types.js";
import type { Workstation } from "../workstations.js";

export interface BenchState {
  rows: RosterRow[];
  selectedId: string | null;
  /** Whether the socket that would fill `rows` is up - `null` until it has
   * settled either way. Read by `Roster.tsx` to tell an empty-but-live
   * roster (draw the skeleton) from an empty-and-offline one (the offline
   * banner already says so; a skeleton there would promise a roster that is
   * not coming). See `useRoster.ts`'s own comment on `live`. */
  live: boolean | null;
  /** Rows answered from the phone's decision sheet that the roster has not
   * caught up to yet - `usePhoneLanding`'s own optimism, handed down so
   * `Row.tsx` can paint the same thing rather than showing the stale "wants
   * you" rail until the next poll (#93). Empty outside the phone flow, since
   * nothing else ever calls `markAnswered`. */
  justAnswered: ReadonlySet<string>;
  /** Ids `useRoster.ts` has not seen before this push - `Row.tsx`'s own
   * arrival, once, for a specialist genuinely appearing rather than the
   * roster being redrawn (#82). */
  newIds: ReadonlySet<string>;
  /** Every computer running Bench on this account. */
  workstations: Workstation[];
  /** What is being looked for on the roster, and the row Enter would open -
   * see useFinder.ts. */
  query?: string;
  aimedId?: string | null;
}

export interface BenchActions {
  /** null deselects - the stage's own way back to the roster below the
   * width breakpoint. See `#stage-back` in StageHead.tsx. */
  select: (id: string | null) => void;
  closeSpecialist: (row: RosterRow) => void;
}

const StateContext = createContext<BenchState>({ rows: [], selectedId: null, live: null, justAnswered: new Set(), newIds: new Set(), workstations: [] });
const ActionsContext = createContext<BenchActions>({ select: () => {}, closeSpecialist: () => {} });

/**
 * The roster and the stage both need to know who is selected, and they sit on
 * opposite sides of the tree. Passing it through every level in between is
 * how a component ends up with props it never reads.
 */
export function BenchProvider({ state, actions, children }: {
  state: BenchState;
  actions: BenchActions;
  children: ReactNode;
}) {
  return (
    <StateContext.Provider value={state}>
      <ActionsContext.Provider value={actions}>{children}</ActionsContext.Provider>
    </StateContext.Provider>
  );
}

export const useBenchState = (): BenchState => useContext(StateContext);
export const useBenchActions = (): BenchActions => useContext(ActionsContext);
