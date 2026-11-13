import { Knock } from "@knocklabs/node";

// ─── Push tokens ───
// Each browser that turns on "Push on this device" gets one FCM token. Knock
// keeps a user's tokens in their FCM channel data and pushes to every one.
//
// Knock's `setChannelData` replaces the whole list, so the browser never
// calls it: it posts its token to /api/push-token and the server merges it in
// here. Read, change, write — two devices registering in the same instant
// could still race, which is acceptable for a per-device switch.

type ChannelData = { data: { tokens: string[] } };

/** The two Knock SDK calls we make, so tests can pass a fake client. */
export type ChannelDataClient = {
  users: {
    getChannelData(userId: string, channelId: string): Promise<{ data: unknown }>;
    setChannelData(
      userId: string,
      channelId: string,
      body: ChannelData
    ): Promise<unknown>;
  };
};

export function pushTokens(knock: ChannelDataClient, channelId: string) {
  async function currentTokens(knockUserId: string): Promise<string[]> {
    try {
      const { data } = await knock.users.getChannelData(knockUserId, channelId);
      return tokensIn(data);
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
  }

  async function update(
    userId: number,
    change: (tokens: string[]) => string[]
  ): Promise<void> {
    const knockUserId = String(userId);
    const before = await currentTokens(knockUserId);
    const after = [...new Set(change(before))];
    if (sameList(before, after)) return;
    await knock.users.setChannelData(knockUserId, channelId, {
      data: { tokens: after },
    });
  }

  return {
    /**
     * Adds this device's token. `replaces` is the token the device had
     * before: browsers rotate tokens, and the old one would only bounce.
     */
    register(userId: number, token: string, { replaces }: { replaces?: string } = {}) {
      return update(userId, (tokens) => [
        ...tokens.filter((existing) => existing !== replaces),
        token,
      ]);
    },

    /** Removes this device's token; the user's other devices keep theirs. */
    unregister(userId: number, token: string) {
      return update(userId, (tokens) =>
        tokens.filter((existing) => existing !== token)
      );
    },
  };
}

// ─── Configuration ───
// Without the push keys (local dev, tests) push is off and the switch says
// so. In production a missing key stops startup.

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

const REQUIRED_KEYS = [
  "KNOCK_SECRET_API_KEY",
  "KNOCK_FCM_CHANNEL_ID",
  "FIREBASE_API_KEY",
  "FIREBASE_PROJECT_ID",
  "FIREBASE_MESSAGING_SENDER_ID",
  "FIREBASE_APP_ID",
  "FIREBASE_VAPID_KEY",
] as const;

type RequiredKey = (typeof REQUIRED_KEYS)[number];

export function pushConfigFromEnv(env: Record<string, string | undefined>): {
  client: PushClientConfig | null;
  tokens: ReturnType<typeof pushTokens> | null;
} {
  const values: Partial<Record<RequiredKey, string>> = {};
  const missing: RequiredKey[] = [];
  for (const key of REQUIRED_KEYS) {
    const value = env[key];
    if (value) values[key] = value;
    else missing.push(key);
  }

  const {
    KNOCK_SECRET_API_KEY,
    KNOCK_FCM_CHANNEL_ID,
    FIREBASE_API_KEY,
    FIREBASE_PROJECT_ID,
    FIREBASE_MESSAGING_SENDER_ID,
    FIREBASE_APP_ID,
    FIREBASE_VAPID_KEY,
  } = values;
  if (
    !KNOCK_SECRET_API_KEY ||
    !KNOCK_FCM_CHANNEL_ID ||
    !FIREBASE_API_KEY ||
    !FIREBASE_PROJECT_ID ||
    !FIREBASE_MESSAGING_SENDER_ID ||
    !FIREBASE_APP_ID ||
    !FIREBASE_VAPID_KEY
  ) {
    if (env.NODE_ENV === "production") {
      throw new Error(
        `${missing.join(", ")} not set. Production sends web push through Knock and FCM, so set them before starting the server.`
      );
    }
    return { client: null, tokens: null };
  }

  return {
    client: {
      firebase: {
        apiKey: FIREBASE_API_KEY,
        projectId: FIREBASE_PROJECT_ID,
        messagingSenderId: FIREBASE_MESSAGING_SENDER_ID,
        appId: FIREBASE_APP_ID,
      },
      vapidKey: FIREBASE_VAPID_KEY,
    },
    tokens: pushTokens(
      new Knock({ apiKey: KNOCK_SECRET_API_KEY }),
      KNOCK_FCM_CHANNEL_ID
    ),
  };
}

// Chosen once, when the server starts, so a missing key fails fast.
const push = pushConfigFromEnv(process.env);

/** The browser's push config, or null when push isn't set up here. */
export function pushClientConfig() {
  return push.client;
}

/** The logged-in user's push tokens in Knock, or null when push is off. */
export function pushTokenStore() {
  return push.tokens;
}

function tokensIn(data: unknown): string[] {
  if (typeof data !== "object" || data === null || !("tokens" in data)) {
    return [];
  }
  const { tokens } = data;
  return Array.isArray(tokens)
    ? tokens.filter((token): token is string => typeof token === "string")
    : [];
}

function sameList(a: string[], b: string[]) {
  return a.length === b.length && a.every((token, i) => token === b[i]);
}

function isNotFound(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 404
  );
}
