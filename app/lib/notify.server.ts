import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Knock } from "@knocklabs/node";
import { eq, inArray } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { db as appDb } from "~/db";
import * as schema from "~/db/schema";
import { UserRole, users } from "~/db/schema";

// ─── Notifications ───
// The app sends every Notification through `notify({ type, to, data })` and
// never imports a Knock SDK. Knock is one transport behind it (docs/adr/0013).
// Without KNOCK_SECRET_API_KEY (local dev, tests) each Notification is written
// to .outbox/notifications/ as a JSON file instead. In production a missing
// key stops startup.
//
// `notify` sends the recipients inline on every trigger, so Knock never needs
// a separate user sync. `to: "platform-admins"` looks up every Platform Admin
// when it fires. `actor` is the user whose action it reports (Knock shows
// their name and avatar); the actor is never notified about their own action. It is called after the database transaction commits,
// and a failed delivery is logged, never thrown: a Notification must not undo
// the change it reports.
//
// Adding a Notification type:
//   1. Add its `{ type, to, data }` shape to the `Notification` union below.
//   2. Map it to its workflow key(s) in `KNOCK_WORKFLOWS`, and add its row
//      to the preferences matrix in app/lib/notification-preferences.ts.
//   3. Add the workflow under knock/workflows/<key>/ (copy refund-declined),
//      then run `npm run knock:push` to push and commit it to Development.
//   4. Call `notify` from the action, after the transaction. When the
//      recipients or data need database lookups, put them in a function in
//      app/lib/notifications.server.ts and test it there with a fake transport.

type UserIds = number | number[];
type Recipients = UserIds | "platform-admins";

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
    }
  | {
      type: "refund-request-opened";
      to: Recipients;
      actor: number;
      data: { course_title: string; amount: string; reason: string };
    }
  | {
      type: "comment-replied";
      to: UserIds;
      actor: number;
      data: CommentData;
    }
  | {
      type: "comment-posted";
      to: UserIds;
      actor: number;
      data: CommentData;
    }
  | {
      type: "enrollment-created";
      to: UserIds;
      actor: number;
      data: { course_title: string; course_id: number };
    }
  | {
      type: "seat-claimed";
      to: UserIds;
      actor: number;
      data: {
        course_title: string;
        seats_claimed: number;
        seats_total: number;
      };
    }
  | {
      type: "purchase-receipt";
      to: UserIds;
      data: {
        course_title: string;
        course_slug: string;
        amount: string;
        purchased_on: string;
        // Null for an Individual Purchase; the Seat count for a Team Licence.
        seats: number | null;
      };
    };

type CommentData = {
  course_title: string;
  lesson_title: string;
  excerpt: string;
  // Path to the lesson, e.g. /courses/test-course/lessons/3
  url: string;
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
  actor?: Recipient;
  data: Notification["data"];
};

export interface NotificationTransport {
  send(delivery: Delivery): Promise<void>;
}

// ─── Knock ───

// Each Notification type triggers its own workflow, named after the type, and
// Knock checks the recipient's preferences on it. A Channel that can't be
// turned off (the spec's "Locked" column) lives in a second
// `<type>-mandatory` workflow with "Override recipient preferences" on,
// because Knock overrides preferences per workflow, never per step.
// purchase-receipt has only its locked Email, so its own workflow overrides
// preferences instead. /settings shows the same locks
// (app/lib/notification-preferences.ts).
const KNOCK_WORKFLOWS: Record<NotificationType, string[]> = {
  "refund-approved": ["refund-approved", "refund-approved-mandatory"],
  "refund-declined": ["refund-declined", "refund-declined-mandatory"],
  "refund-request-opened": [
    "refund-request-opened",
    "refund-request-opened-mandatory",
  ],
  "comment-replied": ["comment-replied"],
  "comment-posted": ["comment-posted"],
  "enrollment-created": ["enrollment-created"],
  "seat-claimed": ["seat-claimed"],
  "purchase-receipt": ["purchase-receipt"],
};

/** The one Knock SDK call we make, so tests can pass a fake client. */
export type KnockClient = {
  workflows: {
    trigger(
      key: string,
      body: {
        recipients: Recipient[];
        actor?: Recipient;
        data: Delivery["data"];
      }
    ): Promise<unknown>;
  };
};

export function knockTransport(knock: KnockClient): NotificationTransport {
  return {
    async send({ type, recipients, actor, data }) {
      const body = { recipients, ...(actor && { actor }), data };
      for (const key of KNOCK_WORKFLOWS[type]) {
        await knock.workflows.trigger(key, body);
      }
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

function toRecipient(user: typeof users.$inferSelect): Recipient {
  return {
    id: String(user.id),
    name: user.name,
    email: user.email,
    avatar: user.avatarUrl,
  };
}

type Db = BetterSQLite3Database<typeof schema>;

export async function notify(
  notification: Notification,
  {
    db = appDb,
    transport = defaultTransport,
  }: { db?: Db; transport?: NotificationTransport } = {}
): Promise<void> {
  try {
    const actorId = "actor" in notification ? notification.actor : undefined;
    const { to } = notification;
    const recipients = (
      to === "platform-admins"
        ? db.select().from(users).where(eq(users.role, UserRole.Admin)).all()
        : db.select().from(users).where(inArray(users.id, [to].flat())).all()
    )
      .filter((user) => user.id !== actorId)
      .map(toRecipient);

    if (recipients.length === 0) return;

    const actor =
      actorId === undefined
        ? undefined
        : db.select().from(users).where(eq(users.id, actorId)).get();

    await transport.send({
      type: notification.type,
      recipients,
      ...(actor && { actor: toRecipient(actor) }),
      data: notification.data,
    });
  } catch (error) {
    console.error(`Could not send the ${notification.type} Notification`, error);
  }
}
