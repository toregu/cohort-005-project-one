import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  mailTransportFromEnv,
  outboxTransport,
  sendEmail,
} from "./mailer.server";

describe("sendEmail", () => {
  it("writes the message to the outbox when there is no Postmark token", async () => {
    const directory = mkdtempSync(join(tmpdir(), "outbox-"));

    await sendEmail(
      { to: "liam@example.com", subject: "Hello", body: "Hi Liam" },
      outboxTransport(directory)
    );

    const files = readdirSync(directory);
    expect(files).toHaveLength(1);
    const written = JSON.parse(readFileSync(join(directory, files[0]), "utf8"));
    expect(written).toMatchObject({
      to: "liam@example.com",
      subject: "Hello",
      body: "Hi Liam",
    });
  });
});

describe("mailTransportFromEnv", () => {
  it("stops a production start when the Postmark token is missing", () => {
    expect(() => mailTransportFromEnv({ NODE_ENV: "production" })).toThrow(
      /POSTMARK_SERVER_TOKEN/
    );
  });

  it("falls back to the outbox outside production", () => {
    expect(() => mailTransportFromEnv({ NODE_ENV: "test" })).not.toThrow();
  });
});
