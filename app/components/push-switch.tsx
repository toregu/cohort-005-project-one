import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Switch } from "~/components/ui/switch";
import {
  onPushChanged,
  readPushDevice,
  turnOffPush,
  turnOnPush,
} from "~/lib/push.client";
import { pushSwitchState, type PushSwitchState } from "~/lib/push-switch";
import type { PushClientConfig } from "~/lib/push.server";

/**
 * "Push on this device": turns web push on or off for this browser only.
 * Turning it on asks the browser for permission from the tap. It never asks
 * when the browser has blocked Cadence or can't do push at all; it explains
 * those states instead.
 */
export function PushSwitch({
  config,
  userId,
}: {
  /** Null when push isn't configured in this environment. */
  config: PushClientConfig | null;
  userId: number;
}) {
  // Unknown until the browser is read after hydration.
  const [state, setState] = useState<PushSwitchState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const read = () => setState(pushSwitchState(readPushDevice(userId)));
    read();
    return onPushChanged(read);
  }, [userId]);

  async function toggle(on: boolean) {
    if (!config || !state) return;
    setBusy(true);
    try {
      if (on && state.kind === "off") await turnOnPush(config, userId);
      if (!on && state.kind === "on") await turnOffPush(userId);
    } catch (error) {
      console.error(error);
      toast.error(
        on ? "Couldn't turn on push here." : "Couldn't turn off push here."
      );
    } finally {
      setState(pushSwitchState(readPushDevice(userId)));
      setBusy(false);
    }
  }

  const enabled =
    config !== null &&
    state !== null &&
    (state.kind === "on" || state.kind === "off");

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-4">
        <label htmlFor="push-on-this-device" className="space-y-0.5">
          <span className="block text-sm font-medium">Push on this device</span>
          <span className="block text-xs text-muted-foreground">
            Applies to this browser only.
          </span>
        </label>
        <Switch
          id="push-on-this-device"
          checked={state?.kind === "on"}
          disabled={!enabled || busy}
          onCheckedChange={toggle}
        />
      </div>
      <PushSwitchHint config={config} state={state} />
    </div>
  );
}

function PushSwitchHint({
  config,
  state,
}: {
  config: PushClientConfig | null;
  state: PushSwitchState | null;
}) {
  if (!config) {
    return <Hint>Push isn't set up in this environment.</Hint>;
  }
  if (state?.kind === "blocked") {
    return (
      <Hint>
        Your browser blocks notifications from Cadence. To unblock them, click
        the icon to the left of the address bar, set Notifications to Allow,
        then reload this page.
      </Hint>
    );
  }
  if (state?.kind === "unsupported") {
    return (
      <Hint>
        {state.addToHomeScreen
          ? "On iPhone and iPad, push works once Cadence is on your Home Screen: tap Share, then Add to Home Screen, and open Cadence from there."
          : "Not supported on this browser."}
      </Hint>
    );
  }
  return null;
}

function Hint({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-xs text-muted-foreground" role="status">
      {children}
    </p>
  );
}
