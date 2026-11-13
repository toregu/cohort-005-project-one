import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Knock } from "@knocklabs/node";
import { inArray } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { db as appDb } from "~/db";
import * as schema from "~/db/schema";
import { users } from "~/db/schema";

// ─── Notifications ───
// The app sends every Notification through `notify({ type, to, data })` and
// never imports a Knock SDK. Knock is one transport behind it (docs/adr/0013).
// Without KNOCK_SECRET_API_KEY (local dev, tests) each Notification is written
// to .outbox/notifications/ as a JSON file instead. In production a missing
// key stops startup.
//
// `notify` sends the recipients inline on every trigger, so Knock never needs
// a separate user sync. It is called after the database transaction commits,
// and a failed delivery is logged, never thrown: a Notification must not undo
// the change it reports.
//
// Adding a Notification type:
//   1. Add its `{ type, to, data }` shape to the `Notification` union below.
//   2. Map it to its workflow key in `KNOCK_WORKFLOWS`.
//   3. Add the workflow under knock/workflows/<key>/ (copy refund-declined),
//      then run `npm run knock:push` to push and commit it to Development.
//   4. Call `notify` from the action, after the transaction.

type UserIds = number | number[];

export type Notification =
  | {
      type: "refund-approved";
      to: UserIds;
      data: {
        course_title: string;
        course_slug: string;
        amount: string;
        note: string | null;
      };
    }
  | {
      type: "refund-declined";
      to: UserIds;
      data: { course_title: string; course_slug: string; reason: string };
    };

export type NotificationType = Notification["type"];

export type Recipient = {
  id: string;
  name: string;
  email: string;
  avatar: string | null;
};

export type Delivery = {
  type: NotificationType;
  recipients: Recipient[];
  data: Notification["data"];
};

export interface NotificationTransport {
  send(delivery: Delivery): Promise<void>;
}

// ─── Knock ───

// Each Notification type triggers one Knock workflow. Today every key equals
// the type name; the table keeps that a choice rather than an accident.
const KNOCK_WORKFLOWS: Record<NotificationType, string> = {
  "refund-approved": "refund-approved",
  "refund-declined": "refund-declined",
};

/** The one Knock SDK call we make, so tests can pass a fake client. */
export type KnockClient = {
  workflows: {
    trigger(
      key: string,
      body: { recipients: Recipient[]; data: Delivery["data"] }
    ): Promise<unknown>;
  };
};

export function knockTransport(knock: KnockClient): NotificationTransport {
  return {
    async send({ type, recipients, data }) {
      await knock.workflows.trigger(KNOCK_WORKFLOWS[type], { recipients, data });
    },
  };
}

// ─── Outbox ───

export function outboxTransport(directory: string): NotificationTransport {
  return {
    async send(delivery) {
      mkdirSync(directory, { recursive: true });
      const file = join(
        directory,
        `${Date.now()}-${delivery.type}-${randomUUID()}.json`
      );
      writeFileSync(file, JSON.stringify(delivery, null, 2));
    },
  };
}

export function notificationTransportFromEnv(
  env: Record<string, string | undefined>
): NotificationTransport {
  const secretKey = env.KNOCK_SECRET_API_KEY;
  if (secretKey) return knockTransport(new Knock({ apiKey: secretKey }));
  if (env.NODE_ENV === "production") {
    throw new Error(
      "KNOCK_SECRET_API_KEY is not set. Production sends Notifications through Knock, so set it before starting the server."
    );
  }
  return outboxTransport(".outbox/notifications");
}

// Chosen once, when the server starts, so a missing key fails fast.
const defaultTransport = notificationTransportFromEnv(process.env);

// ─── notify ───

type Db = BetterSQLite3Database<typeof schema>;

export async function notify(
  notification: Notification,
  {
    db = appDb,
    transport = defaultTransport,
  }: { db?: Db; transport?: NotificationTransport } = {}
): Promise<void> {
  try {
    const recipients = db
      .select()
      .from(users)
      .where(inArray(users.id, [notification.to].flat()))
      .all()
      .map((user) => ({
        id: String(user.id),
        name: user.name,
        email: user.email,
        avatar: user.avatarUrl,
      }));

    await transport.send({
      type: notification.type,
      recipients,
      data: notification.data,
    });
  } catch (error) {
    console.error(`Could not send the ${notification.type} Notification`, error);
  }
}
