import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ─── Transactional email ───
// Postmark delivers every email when POSTMARK_SERVER_TOKEN is set. Without a
// token (local dev, tests) each message is written to .outbox/ as a JSON file
// instead, so it can be read without sending anything. In production a missing
// token stops startup rather than quietly writing emails to disk.

export type Email = {
  to: string;
  subject: string;
  body: string;
};

export interface MailTransport {
  send(email: Email): Promise<void>;
}

const FROM_ADDRESS = "Cadence <hello@cadence.dev>";

export function postmarkTransport(serverToken: string): MailTransport {
  return {
    async send(email) {
      const response = await fetch("https://api.postmarkapp.com/email", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Postmark-Server-Token": serverToken,
        },
        body: JSON.stringify({
          From: FROM_ADDRESS,
          To: email.to,
          Subject: email.subject,
          TextBody: email.body,
          MessageStream: "outbound",
        }),
      });

      if (!response.ok) {
        throw new Error(
          `Postmark rejected the email to ${email.to}: ${response.status}`
        );
      }
    },
  };
}

export function outboxTransport(directory: string): MailTransport {
  return {
    async send(email) {
      mkdirSync(directory, { recursive: true });
      const file = join(directory, `${Date.now()}-${email.to}.json`);
      writeFileSync(
        file,
        JSON.stringify({ from: FROM_ADDRESS, ...email }, null, 2)
      );
    },
  };
}

export function mailTransportFromEnv(
  env: Record<string, string | undefined>
): MailTransport {
  const token = env.POSTMARK_SERVER_TOKEN;
  if (token) return postmarkTransport(token);
  if (env.NODE_ENV === "production") {
    throw new Error(
      "POSTMARK_SERVER_TOKEN is not set. Production sends email through Postmark, so set it before starting the server."
    );
  }
  return outboxTransport(".outbox");
}

// Chosen once, when the server starts, so a missing token fails fast.
const defaultTransport = mailTransportFromEnv(process.env);

export async function sendEmail(
  email: Email,
  transport: MailTransport = defaultTransport
): Promise<void> {
  await transport.send(email);
}
