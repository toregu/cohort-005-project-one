import { generateKeyPairSync } from "node:crypto";
import { decodeJwt, importSPKI, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import {
  knockFromEnv,
  knockPreferences,
  knockTransport,
  pushTokens,
  workflowsFor,
  type ChannelDataClient,
  type FeedConfig,
  type PreferencesClient,
} from "./knock.server";

const CHANNEL = "fcm-channel-id";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const feedEnv = {
  KNOCK_PUBLIC_API_KEY: "pk_test_public",
  KNOCK_FEED_CHANNEL_ID: "feed-channel-id",
  KNOCK_SIGNING_KEY: privateKey,
};

/** Knock's channel data for one channel: `set` replaces the whole list. */
function fakeChannelData(initial: Record<string, string[]> = {}) {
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

type Workflows = Record<string, { channel_types?: Record<string, boolean> } | boolean>;

/** Knock's default preference set per user; "merge" writes merge deeply, as Knock does. */
function fakePreferences(initial: Record<string, Workflows> = {}) {
  const stored = new Map(Object.entries(initial));
  const knock: PreferencesClient = {
    users: {
      async getPreferences(userId, setId) {
        expect(setId).toBe("default");
        const workflows = stored.get(userId);
        if (!workflows) throw Object.assign(new Error("Not found"), { status: 404 });
        return { workflows };
      },
      async setPreferences(userId, setId, body) {
        expect(setId).toBe("default");
        expect(body.__persistence_strategy__).toBe("merge");
        const workflows = { ...stored.get(userId) };
        for (const [key, value] of Object.entries(body.workflows)) {
          const before = workflows[key];
          workflows[key] = {
            channel_types: {
              ...(typeof before === "object" ? before.channel_types : {}),
              ...value.channel_types,
            },
          };
        }
        stored.set(userId, workflows);
        return { workflows };
      },
    },
  };
  return { knock, workflowsOf: (userId: string) => stored.get(userId) };
}

describe("knockPreferences", () => {
  it("reads a person Knock has never seen as everything on", async () => {
    const { knock } = fakePreferences();

    expect(await knockPreferences(knock).read(7)).toEqual({});
  });

  it("reads Knock's channel types back as Push, Feed and Email choices", async () => {
    const { knock } = fakePreferences({
      "7": {
        "comment-replied": { channel_types: { push: false, in_app_feed: true } },
        "refund-approved": { channel_types: { email: false } },
      },
    });

    expect(await knockPreferences(knock).read(7)).toEqual({
      "comment-replied": { push: false, feed: true },
      "refund-approved": { email: false },
    });
  });

  it("reads a whole Notification turned off as every Channel off", async () => {
    const { knock } = fakePreferences({ "7": { "seat-claimed": false } });

    expect(await knockPreferences(knock).read(7)).toEqual({
      "seat-claimed": { push: false, feed: false, email: false },
    });
  });

  it("turns one Channel off without touching the person's other choices", async () => {
    const { knock, workflowsOf } = fakePreferences({
      "7": { "comment-replied": { channel_types: { push: false } } },
    });
    const preferences = knockPreferences(knock);

    await preferences.set(7, "comment-replied", "feed", false);

    expect(await preferences.read(7)).toEqual({
      "comment-replied": { push: false, feed: false },
    });
    expect(workflowsOf("7")).toEqual({
      "comment-replied": { channel_types: { push: false, in_app_feed: false } },
    });
  });

  it("turns a Channel back on", async () => {
    const { knock } = fakePreferences({
      "7": { "comment-replied": { channel_types: { in_app_feed: false } } },
    });
    const preferences = knockPreferences(knock);

    await preferences.set(7, "comment-replied", "feed", true);

    expect(await preferences.read(7)).toEqual({
      "comment-replied": { feed: true },
    });
  });
});

describe("knockTransport", () => {
  it("passes the actor to Knock so the Feed shows who did it", async () => {
    const bodies: unknown[] = [];
    const knock = {
      workflows: {
        async trigger(_key: string, body: unknown) {
          bodies.push(body);
        },
      },
    };
    const sam = { id: "7", name: "Sam Rivera", email: "sam@example.com", avatar: null };
    const ivy = { id: "2", name: "Ivy Teach", email: "ivy@example.com", avatar: null };

    await knockTransport(knock).send({
      type: "enrollment-created",
      recipients: [ivy],
      actor: sam,
      data: { course_title: "Test Course", course_id: 1 },
    });

    expect(bodies).toEqual([
      {
        recipients: [ivy],
        actor: sam,
        data: { course_title: "Test Course", course_id: 1 },
      },
    ]);
  });

  it("triggers the Knock workflow for the Notification's type", async () => {
    const triggered: { key: string; body: unknown }[] = [];
    const knock = {
      workflows: {
        async trigger(key: string, body: unknown) {
          triggered.push({ key, body });
        },
      },
    };
    const recipient = {
      id: "7",
      name: "Sam Rivera",
      email: "sam@example.com",
      avatar: null,
    };

    await knockTransport(knock).send({
      type: "refund-approved",
      recipients: [recipient],
      data: {
        course_title: "Test Course",
        course_slug: "test-course",
        amount: "$79.00",
        note: null,
      },
    });

    const body = {
      recipients: [recipient],
      data: {
        course_title: "Test Course",
        course_slug: "test-course",
        amount: "$79.00",
        note: null,
      },
    };
    // The locked Email goes through its own workflow, which overrides
    // recipient preferences; Push and Feed respect them.
    expect(triggered).toEqual([
      { key: "refund-approved", body },
      { key: "refund-approved-mandatory", body },
    ]);
  });

  it("triggers only the type's own workflow when no Channel is locked", async () => {
    const keys: string[] = [];
    const knock = {
      workflows: {
        async trigger(key: string) {
          keys.push(key);
        },
      },
    };

    await knockTransport(knock).send({
      type: "comment-replied",
      recipients: [{ id: "7", name: "Sam", email: "sam@example.com", avatar: null }],
      data: { course_title: "C", lesson_title: "L", excerpt: "E", url: "/x" },
    });

    expect(keys).toEqual(["comment-replied"]);
  });
});


describe("pushTokens", () => {
  it("adds a device's token without dropping the user's other devices", async () => {
    const { knock, tokensOf } = fakeChannelData({ "7": ["laptop"] });

    await pushTokens(knock, CHANNEL).register(7, "phone");

    expect(tokensOf("7")).toEqual(["laptop", "phone"]);
  });

  it("registers the first device of a user Knock has no push data for", async () => {
    const { knock, tokensOf } = fakeChannelData();

    await pushTokens(knock, CHANNEL).register(7, "laptop");

    expect(tokensOf("7")).toEqual(["laptop"]);
  });

  it("keeps one copy when a device registers the same token again", async () => {
    const { knock, tokensOf } = fakeChannelData({ "7": ["laptop", "phone"] });

    await pushTokens(knock, CHANNEL).register(7, "laptop");

    expect(tokensOf("7")).toEqual(["laptop", "phone"]);
  });

  it("turning push off on one device leaves the user's other devices", async () => {
    const { knock, tokensOf } = fakeChannelData({ "7": ["laptop", "phone"] });

    await pushTokens(knock, CHANNEL).unregister(7, "laptop");

    expect(tokensOf("7")).toEqual(["phone"]);
  });

  it("turning push off is a no-op for a user Knock has no push data for", async () => {
    const { knock, tokensOf } = fakeChannelData();

    await pushTokens(knock, CHANNEL).unregister(7, "laptop");

    expect(tokensOf("7")).toBeUndefined();
  });

  it("drops the device's old token when the browser hands it a new one", async () => {
    const { knock, tokensOf } = fakeChannelData({ "7": ["laptop-old", "phone"] });

    await pushTokens(knock, CHANNEL).register(7, "laptop-new", {
      replaces: "laptop-old",
    });

    expect(tokensOf("7")).toEqual(["phone", "laptop-new"]);
  });
});

describe("workflowsFor", () => {
  it("adds the -mandatory workflow when some of a type's Channels are locked", () => {
    expect(workflowsFor("refund-request-opened")).toEqual([
      "refund-request-opened",
      "refund-request-opened-mandatory",
    ]);
  });

  it("uses only the type's own workflow when all its Channels are locked", () => {
    expect(workflowsFor("purchase-receipt")).toEqual(["purchase-receipt"]);
  });
});

/** The signed user token, failing the test when there is no Feed. */
function userTokenOf(config: FeedConfig | null): string {
  if (!config) throw new Error("Expected a Feed config");
  return config.userToken;
}

describe("the Feed", () => {
  it("gives a logged-in user the Feed keys and their Knock recipient id", async () => {
    const config = await knockFromEnv(feedEnv).feed.forUser(42);

    expect(config).toMatchObject({
      publicKey: "pk_test_public",
      feedId: "feed-channel-id",
      userId: "42",
    });
  });

  it("signs a user token for that user that Knock can verify", async () => {
    const config = await knockFromEnv(feedEnv).feed.forUser(42);

    const { payload } = await jwtVerify(
      userTokenOf(config),
      await importSPKI(publicKey, "RS256")
    );
    expect(payload.sub).toBe("42");
  });

  it("lets the user token expire after 24 hours", async () => {
    const before = Math.floor(Date.now() / 1000);

    const config = await knockFromEnv(feedEnv).feed.forUser(42);

    const { exp } = decodeJwt(userTokenOf(config));
    const day = 24 * 60 * 60;
    expect(exp).toBeGreaterThanOrEqual(before + day);
    expect(exp).toBeLessThanOrEqual(before + day + 5);
  });

  it("gives logged-out visitors no Feed", async () => {
    expect(await knockFromEnv(feedEnv).feed.forUser(null)).toBeNull();
  });

  it("turns the Feed off outside production when the Knock keys are missing", async () => {
    const feed = knockFromEnv({ NODE_ENV: "development" }).feed;

    expect(await feed.forUser(42)).toBeNull();
  });
});

describe("knockFromEnv", () => {
  const everyKey = {
    ...feedEnv,
    KNOCK_SECRET_API_KEY: "sk_test",
    KNOCK_FCM_CHANNEL_ID: CHANNEL,
  };

  it("sets everything up when every Knock key is there", () => {
    const knock = knockFromEnv(everyKey);

    expect(knock.transport).not.toBeNull();
    expect(knock.preferences).not.toBeNull();
    expect(knock.pushTokens).not.toBeNull();
  });

  it("runs without Knock outside production", () => {
    const knock = knockFromEnv({ NODE_ENV: "development" });

    expect(knock.transport).toBeNull();
    expect(knock.preferences).toBeNull();
    expect(knock.pushTokens).toBeNull();
  });

  it("stops a production start when the Knock secret key is missing", () => {
    const { KNOCK_SECRET_API_KEY: _, ...rest } = everyKey;

    expect(() => knockFromEnv({ ...rest, NODE_ENV: "production" })).toThrow(
      /KNOCK_SECRET_API_KEY/
    );
  });

  it("stops a production start when the FCM channel is missing", () => {
    const { KNOCK_FCM_CHANNEL_ID: _, ...rest } = everyKey;

    expect(() => knockFromEnv({ ...rest, NODE_ENV: "production" })).toThrow(
      /KNOCK_FCM_CHANNEL_ID/
    );
  });

  it("stops a production start without the Feed keys, naming each one", () => {
    const { KNOCK_FEED_CHANNEL_ID: _, KNOCK_SIGNING_KEY: __, ...rest } =
      everyKey;

    expect(() => knockFromEnv({ ...rest, NODE_ENV: "production" })).toThrow(
      /KNOCK_FEED_CHANNEL_ID, KNOCK_SIGNING_KEY/
    );
  });
});
