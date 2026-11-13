import { generateKeyPairSync } from "node:crypto";
import { decodeJwt, importSPKI, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import { feedConfigFromEnv } from "./feed.server";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const env = {
  KNOCK_PUBLIC_API_KEY: "pk_test_public",
  KNOCK_FEED_CHANNEL_ID: "feed-channel-id",
  KNOCK_SIGNING_KEY: privateKey,
};

describe("feedConfigFromEnv", () => {
  it("gives a logged-in user the Feed keys and their Knock recipient id", async () => {
    const feed = feedConfigFromEnv(env);

    const config = await feed.forUser(42);

    expect(config).toMatchObject({
      publicKey: "pk_test_public",
      feedId: "feed-channel-id",
      userId: "42",
    });
  });

  it("signs a user token for that user that Knock can verify", async () => {
    const config = await feedConfigFromEnv(env).forUser(42);

    const { payload } = await jwtVerify(
      config!.userToken,
      await importSPKI(publicKey, "RS256")
    );
    expect(payload.sub).toBe("42");
  });

  it("lets the user token expire after 24 hours", async () => {
    const before = Math.floor(Date.now() / 1000);

    const config = await feedConfigFromEnv(env).forUser(42);

    const { exp } = decodeJwt(config!.userToken);
    const day = 24 * 60 * 60;
    expect(exp! - before).toBeGreaterThanOrEqual(day);
    expect(exp! - before).toBeLessThanOrEqual(day + 5);
  });

  it("gives logged-out visitors no Feed", async () => {
    expect(await feedConfigFromEnv(env).forUser(null)).toBeNull();
  });

  it("turns the Feed off outside production when the Knock keys are missing", async () => {
    const feed = feedConfigFromEnv({ NODE_ENV: "development" });

    expect(await feed.forUser(42)).toBeNull();
  });

  it("refuses to start in production without the Feed keys", () => {
    expect(() =>
      feedConfigFromEnv({
        NODE_ENV: "production",
        KNOCK_PUBLIC_API_KEY: "pk_test_public",
      })
    ).toThrow(/KNOCK_FEED_CHANNEL_ID, KNOCK_SIGNING_KEY/);
  });
});
