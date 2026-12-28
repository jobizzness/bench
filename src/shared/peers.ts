/** A shared specialist on another of the developer's machines (#231), as that
 * machine describes it. */
export interface PeerTab {
  id: string;
  label: string;
  model: string;
  status: string;
  /** What `bench tell` takes to reach it. Filled in by the asking machine. */
  address?: string;
}

/** One other machine: the tabs on it that can be messaged about this project,
 * and - when there are none to show - why. */
export interface PeerMachine {
  id: string;
  name: string;
  tabs: PeerTab[];
  note?: string;
}
