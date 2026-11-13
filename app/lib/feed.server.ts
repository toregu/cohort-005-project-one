import { signUserToken } from "@knocklabs/node";

// ─── Feed ───
// The bell in the sidebar shows the logged-in user's Knock Feed. Enhanced
// security is on in Knock, so the browser needs a user token signed with
// KNOCK_SIGNING_KEY; Knock rejects Feed requests without one. The app layout
// loader signs a fresh token on every navigation, so the 24-hour expiry never
// bites an active session.
//
// Without the Feed keys (local dev, tests) there is no bell. In production a
// missing key stops startup.

/** What the browser needs to open the logged-in user's Feed. */
export type FeedConfig = {
  publicKey: string;
  feedId: string;
  /** The Knock recipient id, the same one `notify` sends to. */
  userId: string;
  userToken: string;
};

const TOKEN_LIFETIME_SECONDS = 24 * 60 * 60;

const REQUIRED_KEYS = [
  "KNOCK_PUBLIC_API_KEY",
  "KNOCK_FEED_CHANNEL_ID",
  "KNOCK_SIGNING_KEY",
] as const;

export function feedConfigFromEnv(env: Record<string, string | undefined>) {
  const missing = REQUIRED_KEYS.filter((key) => !env[key]);
  if (missing.length > 0 && env.NODE_ENV === "production") {
    throw new Error(
      `${missing.join(", ")} not set. Production shows the Knock Feed, so set them before starting the server.`
    );
  }

  return {
    async forUser(userId: number | null): Promise<FeedConfig | null> {
      if (userId === null || missing.length > 0) return null;
      const knockUserId = String(userId);
      return {
        publicKey: env.KNOCK_PUBLIC_API_KEY!,
        feedId: env.KNOCK_FEED_CHANNEL_ID!,
        userId: knockUserId,
        userToken: await signUserToken(knockUserId, {
          signingKey: env.KNOCK_SIGNING_KEY,
          expiresInSeconds: TOKEN_LIFETIME_SECONDS,
        }),
      };
    },
  };
}

// Chosen once, when the server starts, so a missing key fails fast.
const feed = feedConfigFromEnv(process.env);

/** The Feed config for the logged-in user, or null for visitors. */
export function feedConfigFor(userId: number | null) {
  return feed.forUser(userId);
}
