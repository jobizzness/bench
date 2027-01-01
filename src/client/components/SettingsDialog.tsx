import { useEffect, useRef, useState } from "react";
import { BackMark } from "./BackMark.js";
import { HeadroomSwitch } from "./HeadroomSwitch.js";
import { HiddenProjects } from "./HiddenProjects.js";
import { HouseRules } from "./HouseRules.js";
import { PeerMessages } from "./PeerMessages.js";
import { PushSwitch } from "./PushSwitch.js";
import { ReasoningEffort } from "./ReasoningEffort.js";
import { Remote } from "./Remote.js";
import { RoleModels } from "./RoleModels.js";
import { ServerLocation } from "./ServerLocation.js";
import { SettingsNav } from "./SettingsNav.js";
import { SettingsSection } from "./SettingsSection.js";
import { SettingSwitch } from "./SettingSwitch.js";
import { ThemePicker } from "./ThemePicker.js";
import { useSettings } from "./useSettings.js";
import type { SectionId } from "./settingsSections.js";

/**
 * Everything about Bench you can change, one section at a time.
 *
 * Only the house rules are saved by hand. Everything else takes effect when
 * it is touched, so there is no Save under a theme that has already changed.
 */
export function SettingsDialog({ open, onClose, activeMachineName }: {
  open: boolean;
  onClose: () => void;
  /** Which machine these settings belong to - `null` for the one that served
   * this page. House rules, models and connections are per-daemon, and there
   * is no single "the settings" across two laptops - see "Machine-global
   * routes" in the Firestore design. */
  activeMachineName: string | null;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Null is the list, which only a phone shows on its own. A wide screen has
  // room for both and opens on the first section.
  const [picked, setPicked] = useState<SectionId | null>(null);
  const current = picked ?? "rules";
  const store = useSettings(open);
  const { settings, loaded, error, change } = store;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!open) { if (dialog.open) dialog.close?.(); return; }
    setPicked(null);
    dialog.showModal?.();
  }, [open]);

  return (
    <dialog
      id="settings-dialog" className="sheet settings" aria-label="Settings"
      data-listing={picked === null} ref={ref}
      // The model picker is a dialog inside this one, and React passes its
      // close event up. Picking a model must not shut the window it was
      // picked in.
      onClose={(event) => { if (event.target === ref.current) onClose(); }}
    >
      <SettingsNav current={current} machineName={activeMachineName} onPick={setPicked} />

      <div className="settings-main">
        <button type="button" id="s-back" onClick={() => setPicked(null)}><BackMark />Settings</button>
        {error && <p id="s-error" className="settings-error" role="alert">{error}</p>}

        {/* Keyed by machine: a rule half-written for one laptop must not turn
            up as an unsaved change to another's. */}
        <HouseRules key={activeMachineName ?? ""} store={store} open={open} current={current} />

        <SettingsSection
          id="models" current={current} title="Models"
          lead="What a new specialist starts on. You can still pick another when you open one."
        >
          <fieldset className="settings-group" disabled={!loaded}>
            <RoleModels chosen={settings.roleModels} onChange={(roleModels) => void change({ roleModels })} />
            <SettingSwitch
              id="s-open-router" label="Offer OpenRouter models"
              note="Adds the OpenRouter catalogue to the model picker. Needs an OpenRouter key, which you add in your profile. A specialist already on one of its models keeps it either way."
              on={settings.showOpenRouter} onChange={(showOpenRouter) => void change({ showOpenRouter })}
            />
            <ReasoningEffort
              value={settings.reasoningEffort}
              onChange={(reasoningEffort) => void change({ reasoningEffort })}
            />
            <HeadroomSwitch open={open} on={settings.headroom} onChange={(headroom) => void change({ headroom })} />
          </fieldset>
        </SettingsSection>

        <SettingsSection id="connections" current={current} title="Connections">
          <Remote open={open} />
          <fieldset className="settings-group" disabled={!loaded}>
            <PeerMessages on={settings.peerMessages} onChange={(peerMessages) => void change({ peerMessages })} />
          </fieldset>
          <ServerLocation open={open} />
        </SettingsSection>

        <SettingsSection
          id="appearance" current={current} title="Appearance"
          lead="Changes as you pick, in this browser only."
        >
          <ThemePicker />
        </SettingsSection>

        <SettingsSection id="notifications" current={current} title="Notifications">
          <PushSwitch open={open} />
        </SettingsSection>

        <SettingsSection
          id="hidden" current={current} title="Hidden projects"
          lead="Left out of the list on this screen. Their specialists keep working, and anything waiting on you still reaches you."
        >
          <HiddenProjects />
        </SettingsSection>
      </div>

      <button type="button" id="s-close" aria-label="Close settings" onClick={onClose}>×</button>
    </dialog>
  );
}
