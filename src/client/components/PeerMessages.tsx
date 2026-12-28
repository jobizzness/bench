/** The switch that lets specialists on this machine and the developer's other
 * machines message each other (#231). */
export function PeerMessages({ on, onChange, awayMachine }: {
  on: boolean;
  onChange: (on: boolean) => void;
  /** The machine these settings belong to, when it is not this page's own. It
   * ignores a relayed change to this switch (#239). */
  awayMachine: string | null;
}) {
  return (
    <>
      <div className="check">
        <input
          type="checkbox" id="s-peer-messages"
          checked={on}
          disabled={awayMachine !== null}
          onChange={(event) => onChange(event.target.checked)}
        />
        <label htmlFor="s-peer-messages">Let shared specialists talk to my other machines</label>
      </div>
      <p className="field-note" id="s-peer-messages-note">
        Only specialists you share, and only between copies of the same
        repository. A message starts a turn, which costs money. Turn it on at
        both ends.
        {awayMachine !== null && ` This can only be changed on ${awayMachine || "that machine"} itself.`}
      </p>
    </>
  );
}
