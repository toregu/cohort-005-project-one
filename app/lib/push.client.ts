import { getApps, initializeApp } from "firebase/app";
import {
  getMessaging,
  getToken,
  onMessage,
  type MessagePayload,
} from "firebase/messaging";
import type { PushClientConfig } from "~/lib/push.server";
import type { PushDevice } from "~/lib/push-switch";

// ─── Push in the browser ───
// Turning push on or off for this device, and listening while a tab is open.
// Push is per device: this browser remembers which users it registered a
// token for, so the switch shows "on" only for them.
//
// `turnOnPush` must run straight from a tap: it asks the browser for
// permission before anything else, so the prompt keeps the user's gesture.

const REGISTERED_KEY = "cadence-push-tokens";
const CHANGED_EVENT = "cadence:push-changed";
/** Posted by the service worker when a push is clicked (see app/push/). */
export const NAVIGATE_MESSAGE = "cadence:push-navigate";

export function readPushDevice(userId: number): PushDevice {
  const supportsPush =
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window;
  return {
    supportsPush,
    isIos:
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      // iPadOS reports itself as a Mac.
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1),
    isStandalone:
      window.matchMedia("(display-mode: standalone)").matches ||
      ("standalone" in navigator && navigator.standalone === true),
    permission: supportsPush ? Notification.permission : "default",
    registered: registeredToken(userId) !== undefined,
  };
}

/** Asks for permission, then registers this device's token for the user. */
export async function turnOnPush(
  config: PushClientConfig,
  userId: number
): Promise<NotificationPermission> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission;

  await registerToken(config, userId, await deviceToken(config));
  return permission;
}

/** Removes this device's token; the user's other devices keep pushing. */
export async function turnOffPush(userId: number): Promise<void> {
  const token = registeredToken(userId);
  if (token) await postToken({ intent: "unregister", token });
  rememberToken(userId, undefined);
}

/**
 * While a tab is open: re-registers the token if the browser rotated it, and
 * hands foreground pushes to `onForeground` (the browser shows nothing for a
 * focused tab). Returns a function that stops listening.
 */
export async function listenForPush(
  config: PushClientConfig,
  userId: number,
  onForeground: (payload: MessagePayload) => void
): Promise<() => void> {
  if (Notification.permission !== "granted" || !registeredToken(userId)) {
    return () => {};
  }
  await registerToken(config, userId, await deviceToken(config));
  return onMessage(getMessaging(firebaseApp(config)), onForeground);
}

/**
 * Forgets every other user's token record. Logout and switching users remove
 * the previous user's token in Knock (`releaseBrowserPush`), so a record left
 * here would show their switch "on" when it isn't. `userId` is null once
 * logged out.
 */
export function forgetOtherPushUsers(userId: number | null): void {
  const stored = registeredTokens();
  const kept = userId === null ? undefined : stored[String(userId)];
  const others = Object.keys(stored).filter((id) => id !== String(userId));
  if (others.length === 0) return;
  try {
    localStorage.setItem(
      REGISTERED_KEY,
      JSON.stringify(kept ? { [String(userId)]: kept } : {})
    );
  } catch {
    // Storage blocked: nothing was stored to forget.
  }
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

/** Calls `callback` whenever push is turned on or off in this tab. */
export function onPushChanged(callback: () => void): () => void {
  window.addEventListener(CHANGED_EVENT, callback);
  return () => window.removeEventListener(CHANGED_EVENT, callback);
}

// ─── Internals ───

function firebaseApp(config: PushClientConfig) {
  return getApps()[0] ?? initializeApp(config.firebase);
}

async function deviceToken(config: PushClientConfig): Promise<string> {
  const serviceWorkerRegistration = await navigator.serviceWorker.register(
    "/firebase-messaging-sw.js"
  );
  return getToken(getMessaging(firebaseApp(config)), {
    vapidKey: config.vapidKey,
    serviceWorkerRegistration,
  });
}

async function registerToken(
  config: PushClientConfig,
  userId: number,
  token: string
) {
  const previous = registeredToken(userId);
  if (previous !== token) {
    await postToken({
      intent: "register",
      token,
      ...(previous && { replaces: previous }),
    });
  }
  rememberToken(userId, token);
}

async function postToken(body: {
  intent: "register" | "unregister";
  token: string;
  replaces?: string;
}) {
  const response = await fetch("/api/push-token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Could not ${body.intent} this device for push.`);
  }
}

function registeredTokens(): Record<string, string> {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(REGISTERED_KEY) ?? "{}"
    );
    if (typeof stored !== "object" || stored === null) return {};
    return Object.fromEntries(
      Object.entries(stored).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string"
      )
    );
  } catch {
    return {};
  }
}

function registeredToken(userId: number): string | undefined {
  return registeredTokens()[String(userId)];
}

function rememberToken(userId: number, token: string | undefined) {
  const { [String(userId)]: previous, ...others } = registeredTokens();
  if (previous === token) return;
  const next = token ? { ...others, [String(userId)]: token } : others;
  try {
    localStorage.setItem(REGISTERED_KEY, JSON.stringify(next));
  } catch {
    // Storage blocked: the switch reads "off" next time, which is safe.
  }
  window.dispatchEvent(new Event(CHANGED_EVENT));
}
