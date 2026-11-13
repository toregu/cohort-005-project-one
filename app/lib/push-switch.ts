// The "Push on this device" switch shows one of four states. Push is per
// device: permission belongs to the browser, and a token is registered for
// the user who turned the switch on in it.

export type PushDevice = {
  /** Service worker, Push API and Notification API all present. */
  supportsPush: boolean;
  /** iPhone or iPad, where push works only from a Home Screen app. */
  isIos: boolean;
  /** Opened as an installed (Home Screen) app. */
  isStandalone: boolean;
  permission: NotificationPermission;
  /** This browser's token is registered for the logged-in user. */
  registered: boolean;
};

export type PushSwitchState =
  | { kind: "on" }
  | { kind: "off" }
  | { kind: "blocked" }
  | { kind: "unsupported"; addToHomeScreen: boolean };

export function pushSwitchState(device: PushDevice): PushSwitchState {
  if (!device.supportsPush) {
    return {
      kind: "unsupported",
      addToHomeScreen: device.isIos && !device.isStandalone,
    };
  }
  if (device.permission === "denied") return { kind: "blocked" };
  if (device.permission === "granted" && device.registered) {
    return { kind: "on" };
  }
  return { kind: "off" };
}
