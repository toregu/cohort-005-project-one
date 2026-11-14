import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq, inArray } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { db as appDb } from "~/db";
import * as schema from "~/db/schema";
import { UserRole, users } from "~/db/schema";
import { knockNotificationTransport } from "~/lib/knock.server";
import type { NotificationType } from "~/lib/notification-types";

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
//   1. Add it to `NOTIFICATION_TYPES` (app/lib/notification-types.ts) and
//      its `{ type, to, data }` shape to the `Notification` union below (the
//      compiler checks they match).
//   2. Add its row to the catalog in app/lib/notification-preferences.ts. Its
//      locked Channels decide its Knock workflows: a type with both locked
//      and optional Channels also triggers `<type>-mandatory`.
//   3. Add the workflow(s) under knock/workflows/<key>/ (copy
//      refund-declined), then run `npm run knock:push` to push and commit
//      them to Development.
//   4. Call `notify` from the action, after the transaction. When the
//      recipients or data need database lookups, put them in a function in
//      app/lib/notifications.server.ts and test it there with a fake transport.

export type { NotificationType };

type UserIds = number | number[];
type Recipients = UserIds | "platform-admins";

export type Notification =
  | {
      type: "refund-approved";
      to: UserIds;
      data: CourseData & { amount: string; note: string | null };
    }
  | {
      type: "refund-declined";
      to: UserIds;
      data: CourseData & { reason: string };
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
      data: CourseData & {
        amount: string;
        purchased_on: string;
        // Null for an Individual Purchase; the Seat count for a Team Licence.
        seats: number | null;
      };
    };

/** The course a refund or receipt is about; emails link to its page. */
export type CourseData = { course_title: string; course_slug: string };

type CommentData = {
  course_title: string;
  lesson_title: string;
  excerpt: string;
  // Path to the lesson, e.g. /courses/test-course/lessons/3
  url: string;
};

// Fails to compile when a type in NOTIFICATION_TYPES has no shape in the
// union, or a shape's type is missing from NOTIFICATION_TYPES.
type Unmatched =
  | Exclude<NotificationType, Notification["type"]>
  | Exclude<Notification["type"], NotificationType>;
const everyTypeHasAShape: [Unmatched] extends [never] ? true : never =
  true;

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

// Knock when it is set up, otherwise the outbox. knock.server.ts stops a
// production start without the Knock key.
const defaultTransport =
  knockNotificationTransport ?? outboxTransport(".outbox/notifications");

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
