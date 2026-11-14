import { describe, expect, it, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { UserRole, users } from "~/db/schema";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  knockTransport,
  notificationTransportFromEnv,
  notify,
  outboxTransport,
  type Delivery, type NotificationTransport } from "./notify.server";

function recordingTransport() {
  const sent: Delivery[] = [];
  const transport: NotificationTransport = {
    async send(delivery) {
      sent.push(delivery);
    },
  };
  return { sent, transport };
}

describe("notify", () => {
  it("sends the recipient inline with the Notification's data", async () => {
    const db = createTestDb();
    const { user } = seedBaseData(db);
    const { sent, transport } = recordingTransport();

    await notify(
      {
        type: "refund-declined",
        to: user.id,
        data: {
          course_title: "Test Course",
          course_slug: "test-course",
          reason: "You finished the course.",
        },
      },
      { db, transport }
    );

    expect(sent).toEqual([
      {
        type: "refund-declined",
        recipients: [
          {
            id: String(user.id),
            name: "Test User",
            email: "test@example.com",
            avatar: null,
          },
        ],
        data: {
          course_title: "Test Course",
          course_slug: "test-course",
          reason: "You finished the course.",
        },
      },
    ]);
  });

  it("looks up every Platform Admin when sent to platform-admins", async () => {
    const db = createTestDb();
    const { user } = seedBaseData(db);
    const admins = db
      .insert(users)
      .values([
        { name: "Ada Admin", email: "ada@example.com", role: UserRole.Admin },
        { name: "Bo Admin", email: "bo@example.com", role: UserRole.Admin },
      ])
      .returning()
      .all();
    const { sent, transport } = recordingTransport();

    await notify(
      {
        type: "refund-request-opened",
        to: "platform-admins",
        actor: user.id,
        data: {
          course_title: "Test Course",
          amount: "$79.00",
          reason: "It moved too fast.",
        },
      },
      { db, transport }
    );

    expect(sent).toHaveLength(1);
    expect(sent[0].recipients.map((r) => r.email).sort()).toEqual([
      "ada@example.com",
      "bo@example.com",
    ]);
    expect(sent[0].recipients.map((r) => r.id).sort()).toEqual(
      admins.map((a) => String(a.id)).sort()
    );
    expect(sent[0].actor).toEqual({
      id: String(user.id),
      name: "Test User",
      email: "test@example.com",
      avatar: null,
    });
  });

  it("never notifies the actor about their own action", async () => {
    const db = createTestDb();
    const { instructor } = seedBaseData(db);
    const { sent, transport } = recordingTransport();

    await notify(
      {
        type: "enrollment-created",
        to: instructor.id,
        actor: instructor.id,
        data: { course_title: "Test Course", course_id: 1 },
      },
      { db, transport }
    );

    expect(sent).toEqual([]);
  });

  it("logs a failed delivery instead of throwing", async () => {
    const db = createTestDb();
    const { user } = seedBaseData(db);
    const failing: NotificationTransport = {
      async send() {
        throw new Error("Knock is down");
      },
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      notify(
        {
          type: "refund-approved",
          to: user.id,
          data: {
            course_title: "Test Course",
            course_slug: "test-course",
            amount: "$79.00",
            note: null,
          },
        },
        { db, transport: failing }
      )
    ).resolves.toBeUndefined();

    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("refund-approved"),
      expect.objectContaining({ message: "Knock is down" })
    );
    logged.mockRestore();
  });
});

describe("outboxTransport", () => {
  it("writes each Notification to its own JSON file instead of sending it", async () => {
    const directory = join(mkdtempSync(join(tmpdir(), "outbox-")), "notifications");
    const delivery: Delivery = {
      type: "refund-declined",
      recipients: [
        { id: "7", name: "Sam Rivera", email: "sam@example.com", avatar: null },
      ],
      data: {
        course_title: "Test Course",
        course_slug: "test-course",
        reason: "You finished the course.",
      },
    };

    await outboxTransport(directory).send(delivery);
    await outboxTransport(directory).send(delivery);

    const files = readdirSync(directory);
    expect(files).toHaveLength(2);
    expect(JSON.parse(readFileSync(join(directory, files[0]), "utf8"))).toEqual(
      delivery
    );
  });
});

describe("notificationTransportFromEnv", () => {
  it("stops a production start when the Knock secret key is missing", () => {
    expect(() => notificationTransportFromEnv({ NODE_ENV: "production" })).toThrow(
      /KNOCK_SECRET_API_KEY/
    );
  });

  it("falls back to the outbox outside production", () => {
    expect(() => notificationTransportFromEnv({ NODE_ENV: "test" })).not.toThrow();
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
