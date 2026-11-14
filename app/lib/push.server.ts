import { requiredEnv } from "~/lib/env.server";
import { pushTokenStore, type PushTokenStore } from "~/lib/knock.server";
import { getCurrentUserId, getPushToken } from "~/lib/session";

// ─── Web push ───
// The browser gets an FCM token from Firebase and posts it to
// /api/push-token, which keeps it in Knock (`pushTokenStore`) and remembers
// it in the session. The session copy is how logout and switching users stop
// the previous user's pushes reaching this browser (`releaseBrowserPush`).
//
// Without the Firebase keys (local dev, tests) push is off and the switch
// says so. In production a missing key stops startup.

/** What the browser needs to get an FCM token. All of it is public. */
export type PushClientConfig = {
  firebase: {
    apiKey: string;
    projectId: string;
    messagingSenderId: string;
    appId: string;
  };
  vapidKey: string;
};

export function pushConfigFromEnv(
  env: Record<string, string | undefined>
): PushClientConfig | null {
  const keys = requiredEnv(
    env,
    [
      "FIREBASE_API_KEY",
      "FIREBASE_PROJECT_ID",
      "FIREBASE_MESSAGING_SENDER_ID",
      "FIREBASE_APP_ID",
      "FIREBASE_VAPID_KEY",
    ],
    "sends web push through FCM"
  );
  if (!keys) return null;
  return {
    firebase: {
      apiKey: keys.FIREBASE_API_KEY,
      projectId: keys.FIREBASE_PROJECT_ID,
      messagingSenderId: keys.FIREBASE_MESSAGING_SENDER_ID,
      appId: keys.FIREBASE_APP_ID,
    },
    vapidKey: keys.FIREBASE_VAPID_KEY,
  };
}

/** The browser's push config, or null when push isn't set up here. */
export const pushClientConfig = pushConfigFromEnv(process.env);

/**
 * Called on logout and when switching users, before the session changes:
 * removes this browser's token from the user who registered it, so their
 * pushes stop arriving here. Never throws: a Knock outage must not keep
 * anyone logged in.
 */
export async function releaseBrowserPush(
  request: Request,
  tokens: PushTokenStore | null = pushTokenStore
): Promise<void> {
  const userId = await getCurrentUserId(request);
  const token = await getPushToken(request);
  if (!tokens || userId === null || token === null) return;
  try {
    await tokens.unregister(userId, token);
  } catch (error) {
    console.error("Could not remove this browser's push token", error);
  }
}
