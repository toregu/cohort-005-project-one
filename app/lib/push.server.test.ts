import { describe, expect, it } from "vitest";
import {
  pushConfigFromEnv,
  pushTokens,
  type ChannelDataClient,
} from "./push.server";

const CHANNEL = "fcm-channel-id";

/** Knock's channel data for one channel: `set` replaces the whole list. */
function fakeKnock(initial: Record<string, string[]> = {}) {
  const stored = new Map(Object.entries(initial));
  const knock: ChannelDataClient = {
    users: {
      async getChannelData(userId, channelId) {
        expect(channelId).toBe(CHANNEL);
        const tokens = stored.get(userId);
        if (!tokens) throw Object.assign(new Error("Not found"), { status: 404 });
        return { data: { tokens } };
      },
      async setChannelData(userId, channelId, { data }) {
        expect(channelId).toBe(CHANNEL);
        stored.set(userId, data.tokens);
        return { data };
      },
    },
  };
  return { knock, tokensOf: (userId: string) => stored.get(userId) };
}

const env = {
  KNOCK_SECRET_API_KEY: "sk_test",
  KNOCK_FCM_CHANNEL_ID: CHANNEL,
  FIREBASE_API_KEY: "firebase-api-key",
  FIREBASE_PROJECT_ID: "cadence-dev",
  FIREBASE_MESSAGING_SENDER_ID: "1234",
  FIREBASE_APP_ID: "1:1234:web:abcd",
  FIREBASE_VAPID_KEY: "vapid-public-key",
};

describe("pushConfigFromEnv", () => {
  it("gives the browser the public Firebase config and VAPID key", () => {
    expect(pushConfigFromEnv(env).client).toEqual({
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

    const config = pushConfigFromEnv({ ...rest, NODE_ENV: "development" });

    expect(config.client).toBeNull();
    expect(config.tokens).toBeNull();
  });

  it("stops a production start that is missing a push key", () => {
    const { KNOCK_FCM_CHANNEL_ID: _, ...rest } = env;

    expect(() => pushConfigFromEnv({ ...rest, NODE_ENV: "production" })).toThrow(
      /KNOCK_FCM_CHANNEL_ID/
    );
  });
});

describe("pushTokens", () => {
  it("adds a device's token without dropping the user's other devices", async () => {
    const { knock, tokensOf } = fakeKnock({ "7": ["laptop"] });

    await pushTokens(knock, CHANNEL).register(7, "phone");

    expect(tokensOf("7")).toEqual(["laptop", "phone"]);
  });

  it("registers the first device of a user Knock has no push data for", async () => {
    const { knock, tokensOf } = fakeKnock();

    await pushTokens(knock, CHANNEL).register(7, "laptop");

    expect(tokensOf("7")).toEqual(["laptop"]);
  });

  it("keeps one copy when a device registers the same token again", async () => {
    const { knock, tokensOf } = fakeKnock({ "7": ["laptop", "phone"] });

    await pushTokens(knock, CHANNEL).register(7, "laptop");

    expect(tokensOf("7")).toEqual(["laptop", "phone"]);
  });

  it("turning push off on one device leaves the user's other devices", async () => {
    const { knock, tokensOf } = fakeKnock({ "7": ["laptop", "phone"] });

    await pushTokens(knock, CHANNEL).unregister(7, "laptop");

    expect(tokensOf("7")).toEqual(["phone"]);
  });

  it("turning push off is a no-op for a user Knock has no push data for", async () => {
    const { knock, tokensOf } = fakeKnock();

    await pushTokens(knock, CHANNEL).unregister(7, "laptop");

    expect(tokensOf("7")).toBeUndefined();
  });

  it("drops the device's old token when the browser hands it a new one", async () => {
    const { knock, tokensOf } = fakeKnock({ "7": ["laptop-old", "phone"] });

    await pushTokens(knock, CHANNEL).register(7, "laptop-new", {
      replaces: "laptop-old",
    });

    expect(tokensOf("7")).toEqual(["phone", "laptop-new"]);
  });
});
