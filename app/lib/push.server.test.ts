import { describe, expect, it } from "vitest";
import { pushTokens, type ChannelDataClient } from "./knock.server";
import { pushConfigFromEnv, releaseBrowserPush } from "./push.server";
import { getPushToken, setCurrentUserId, setPushToken } from "./session";

const CHANNEL = "fcm-channel-id";

const env = {
  FIREBASE_API_KEY: "firebase-api-key",
  FIREBASE_PROJECT_ID: "cadence-dev",
  FIREBASE_MESSAGING_SENDER_ID: "1234",
  FIREBASE_APP_ID: "1:1234:web:abcd",
  FIREBASE_VAPID_KEY: "vapid-public-key",
};

describe("pushConfigFromEnv", () => {
  it("gives the browser the public Firebase config and VAPID key", () => {
    expect(pushConfigFromEnv(env)).toEqual({
      firebase: {
        apiKey: "firebase-api-key",
        projectId: "cadence-dev",
        messagingSenderId: "1234",
        appId: "1:1234:web:abcd",
      },
      vapidKey: "vapid-public-key",
    });
  });

  it("turns push off outside production when a key is missing", () => {
    const { FIREBASE_VAPID_KEY: _, ...rest } = env;

    expect(pushConfigFromEnv({ ...rest, NODE_ENV: "development" })).toBeNull();
  });

  it("stops a production start that is missing a push key", () => {
    const { FIREBASE_VAPID_KEY: _, ...rest } = env;

    expect(() => pushConfigFromEnv({ ...rest, NODE_ENV: "production" })).toThrow(
      /FIREBASE_VAPID_KEY/
    );
  });
});

/** Knock's FCM channel data, keyed by Knock user id. */
function fakeKnock(initial: Record<string, string[]>) {
  const stored = new Map(Object.entries(initial));
  const knock: ChannelDataClient = {
    users: {
      async getChannelData(userId) {
        return { data: { tokens: stored.get(userId) ?? [] } };
      },
      async setChannelData(userId, _channelId, { data }) {
        stored.set(userId, data.tokens);
        return { data };
      },
    },
  };
  return { tokens: pushTokens(knock, CHANNEL), tokensOf: (id: string) => stored.get(id) };
}

/** A request from a browser whose session carries `cookie`. */
function requestWith(cookie?: string) {
  return new Request("http://localhost/", {
    headers: cookie ? { Cookie: cookie.split(";")[0] } : {},
  });
}

/** A browser logged in as `userId`, with `token` registered for push. */
async function browserWithPush(userId: number, token: string) {
  const loggedIn = await setCurrentUserId(requestWith(), userId);
  return requestWith(await setPushToken(requestWith(loggedIn), token));
}

describe("releaseBrowserPush", () => {
  it("removes this browser's token from the user who registered it", async () => {
    const { tokens, tokensOf } = fakeKnock({ "7": ["laptop", "phone"] });

    await releaseBrowserPush(await browserWithPush(7, "laptop"), tokens);

    expect(tokensOf("7")).toEqual(["phone"]);
  });

  it("leaves Knock alone when this browser never turned push on", async () => {
    const { tokens, tokensOf } = fakeKnock({ "7": ["phone"] });
    const loggedIn = requestWith(await setCurrentUserId(requestWith(), 7));

    await releaseBrowserPush(loggedIn, tokens);

    expect(tokensOf("7")).toEqual(["phone"]);
  });

  it("still lets the user leave when Knock is unreachable", async () => {
    const failing: ChannelDataClient = {
      users: {
        async getChannelData() {
          throw new Error("Knock is down");
        },
        async setChannelData() {
          throw new Error("Knock is down");
        },
      },
    };

    await expect(
      releaseBrowserPush(
        await browserWithPush(7, "laptop"),
        pushTokens(failing, CHANNEL)
      )
    ).resolves.toBeUndefined();
  });

  it("forgets the token when the browser switches to another user", async () => {
    const browser = await browserWithPush(7, "laptop");

    const switched = requestWith(await setCurrentUserId(browser, 8));

    expect(await getPushToken(switched)).toBeNull();
  });
});
