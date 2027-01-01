import { SettingSwitch } from "./SettingSwitch.js";

/** The switch that lets specialists on this machine and the developer's other
 * machines message each other (#231). */
export function PeerMessages({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <SettingSwitch
      id="s-peer-messages" label="Let shared specialists talk to my other machines"
      note="Only specialists you share, and only between copies of the same repository. A message starts a turn, which costs money. Turn it on at both ends."
      on={on} onChange={onChange}
    />
  );
}
