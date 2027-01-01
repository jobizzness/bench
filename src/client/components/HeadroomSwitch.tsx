import { useEffect, useState } from "react";
import { authFetch } from "../api.js";
import { SettingSwitch } from "./SettingSwitch.js";

type HeadroomStatus = {
  installed: boolean; state: string; url: string | null; port: number; reason: string | null;
};

/**
 * The sentence under the switch, one per state the proxy can be in. A
 * daemon that never answered reads as "not installed", which is the note
 * that tells the developer what to do rather than one that misleads.
 */
function headroomNote(status: HeadroomStatus | null): string {
  if (status === null || !status.installed) {
    return 'Headroom is not installed. Install it with: uv tool install --python 3.12 "headroom-ai[proxy]"';
  }
  if (status.state === "up") {
    return `Running at ${status.url ?? `http://127.0.0.1:${status.port}`}. Applies to specialists that talk to Anthropic directly, from their next start. Gemini specialists are not routed through it.`;
  }
  if (status.state === "starting") {
    return "Headroom is starting. Applies to specialists that talk to Anthropic directly, once it is up.";
  }
  if (status.state === "failed") {
    return `Headroom failed to start${status.reason ? ` (${status.reason})` : ""}. Specialists run without it until it does.`;
  }
  return "Headroom is installed but not running. Specialists run without it.";
}

export function HeadroomSwitch({ open, on, onChange }: {
  open: boolean; on: boolean; onChange: (on: boolean) => void;
}) {
  // Asked when the window opens: guessing would tell the developer to install
  // a thing that is already running.
  const [status, setStatus] = useState<HeadroomStatus | null>(null);

  useEffect(() => {
    if (!open) return;
    void (async () => {
      const res = await authFetch("/api/headroom").catch(() => null);
      if (res?.ok) setStatus(await res.json());
    })();
  }, [open]);

  return (
    <SettingSwitch
      id="s-headroom" label="Compress prompts with Headroom" note={headroomNote(status)}
      on={on} disabled={status !== null && !status.installed} onChange={onChange}
    />
  );
}
