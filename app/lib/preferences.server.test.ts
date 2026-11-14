import { describe, expect, it } from "vitest";
import {
  knockPreferences,
  preferencesFromEnv,
  type PreferencesClient,
} from "./preferences.server";

type Workflows = Record<string, { channel_types?: Record<string, boolean> } | boolean>;

/** Knock's default preference set per user; "merge" writes merge deeply, as Knock does. */
function fakeKnock(initial: Record<string, Workflows> = {}) {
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
    const { knock } = fakeKnock();

    expect(await knockPreferences(knock).read(7)).toEqual({});
  });

  it("reads Knock's channel types back as Push, Feed and Email choices", async () => {
    const { knock } = fakeKnock({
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
    const { knock } = fakeKnock({ "7": { "seat-claimed": false } });

    expect(await knockPreferences(knock).read(7)).toEqual({
      "seat-claimed": { push: false, feed: false, email: false },
    });
  });

  it("turns one Channel off without touching the person's other choices", async () => {
    const { knock, workflowsOf } = fakeKnock({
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
    const { knock } = fakeKnock({
      "7": { "comment-replied": { channel_types: { in_app_feed: false } } },
    });
    const preferences = knockPreferences(knock);

    await preferences.set(7, "comment-replied", "feed", true);

    expect(await preferences.read(7)).toEqual({
      "comment-replied": { feed: true },
    });
  });
});

describe("preferencesFromEnv", () => {
  it("has no preferences outside production without a Knock key", () => {
    expect(preferencesFromEnv({ NODE_ENV: "development" })).toBeNull();
  });

  it("uses Knock when the secret key is set", () => {
    expect(preferencesFromEnv({ KNOCK_SECRET_API_KEY: "sk_test" })).not.toBeNull();
  });
});
