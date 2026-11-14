import { describe, expect, it } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { eq } from "drizzle-orm";
import * as schema from "~/db/schema";
import {
  approveRefundRequest,
  declineRefundRequest,
  raiseRefundRequest,
} from "./refunds.server";
import type { Delivery, NotificationTransport } from "./notify.server";
import {
  notifyCommentCreated,
  notifyEnrollmentCreated,
  notifyPurchaseReceipt,
  notifySeatClaimed,
  notifyRefundDecided,
  notifyRefundRequestOpened,
} from "./notifications.server";

function recordingTransport() {
  const sent: Delivery[] = [];
  const transport: NotificationTransport = {
    async send(delivery) {
      sent.push(delivery);
    },
  };
  return { sent, transport };
}

function emails(delivery: Delivery) {
  return delivery.recipients.map((r) => r.email).sort();
}

function addAdmin(db: ReturnType<typeof createTestDb>, name: string, email: string) {
  return db
    .insert(schema.users)
    .values({ name, email, role: schema.UserRole.Admin })
    .returning()
    .get();
}

describe("notifyRefundRequestOpened", () => {
  it("tells every Platform Admin who asked for a refund on which course", async () => {
    const db = createTestDb();
    const { user, course } = seedBaseData(db);
    addAdmin(db, "Ada Admin", "ada@example.com");
    addAdmin(db, "Bo Admin", "bo@example.com");
    const purchase = db
      .insert(schema.purchases)
      .values({ userId: user.id, courseId: course.id, amountPaid: 7900 })
      .returning()
      .get();
    db.insert(schema.enrollments)
      .values({ userId: user.id, courseId: course.id })
      .run();
    const raised = raiseRefundRequest(
      db,
      purchase.id,
      user.id,
      "It moved too fast for me.",
      new Date()
    );
    if (!raised.ok) throw new Error(raised.error);
    const { sent, transport } = recordingTransport();

    await notifyRefundRequestOpened(raised.refundRequestId, { db, transport });

    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe("refund-request-opened");
    expect(emails(sent[0])).toEqual(["ada@example.com", "bo@example.com"]);
    expect(sent[0].actor?.name).toBe("Test User");
    expect(sent[0].data).toEqual({
      course_title: "Test Course",
      amount: "$79.00",
      reason: "It moved too fast for me.",
    });
  });
});

function seedLesson(db: ReturnType<typeof createTestDb>, courseId: number) {
  const mod = db
    .insert(schema.modules)
    .values({ courseId, title: "Basics", position: 1 })
    .returning()
    .get();
  return db
    .insert(schema.lessons)
    .values({ moduleId: mod.id, title: "What is TypeScript?", position: 1 })
    .returning()
    .get();
}

function addComment(
  db: ReturnType<typeof createTestDb>,
  values: { userId: number; lessonId: number; parentId?: number; body: string }
) {
  return db.insert(schema.comments).values(values).returning().get();
}

describe("notifyCommentCreated", () => {
  it("tells a Comment's author about a Reply, with the lesson and an excerpt", async () => {
    const db = createTestDb();
    const { user, instructor, course } = seedBaseData(db);
    const lesson = seedLesson(db, course.id);
    const question = addComment(db, {
      userId: user.id,
      lessonId: lesson.id,
      body: "Why use interfaces?",
    });
    const reply = addComment(db, {
      userId: instructor.id,
      lessonId: lesson.id,
      parentId: question.id,
      body: "Because they can be extended and merged.",
    });
    const { sent, transport } = recordingTransport();

    await notifyCommentCreated(reply.id, { db, transport });

    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe("comment-replied");
    expect(emails(sent[0])).toEqual(["test@example.com"]);
    expect(sent[0].actor?.name).toBe("Test Instructor");
    expect(sent[0].data).toEqual({
      course_title: "Test Course",
      lesson_title: "What is TypeScript?",
      excerpt: "Because they can be extended and merged.",
      url: `/courses/test-course/lessons/${lesson.id}`,
    });
  });

  it("does not notify an author who replies to themselves", async () => {
    const db = createTestDb();
    const { user, course } = seedBaseData(db);
    const lesson = seedLesson(db, course.id);
    const question = addComment(db, {
      userId: user.id,
      lessonId: lesson.id,
      body: "Why use interfaces?",
    });
    const followUp = addComment(db, {
      userId: user.id,
      lessonId: lesson.id,
      parentId: question.id,
      body: "Never mind, found it.",
    });
    const { sent, transport } = recordingTransport();

    await notifyCommentCreated(followUp.id, { db, transport });

    expect(sent).toEqual([]);
  });

  it("tells the course's Instructor about a new top-level Comment", async () => {
    const db = createTestDb();
    const { user, course } = seedBaseData(db);
    const lesson = seedLesson(db, course.id);
    const question = addComment(db, {
      userId: user.id,
      lessonId: lesson.id,
      body: "Why use interfaces?",
    });
    const { sent, transport } = recordingTransport();

    await notifyCommentCreated(question.id, { db, transport });

    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe("comment-posted");
    expect(emails(sent[0])).toEqual(["instructor@example.com"]);
    expect(sent[0].actor?.name).toBe("Test User");
    expect(sent[0].data).toMatchObject({
      lesson_title: "What is TypeScript?",
      excerpt: "Why use interfaces?",
    });
  });

  it("does not notify the Instructor about their own top-level Comment", async () => {
    const db = createTestDb();
    const { instructor, course } = seedBaseData(db);
    const lesson = seedLesson(db, course.id);
    const note = addComment(db, {
      userId: instructor.id,
      lessonId: lesson.id,
      body: "Welcome to the lesson!",
    });
    const { sent, transport } = recordingTransport();

    await notifyCommentCreated(note.id, { db, transport });

    expect(sent).toEqual([]);
  });

  it("shortens a long Comment to an excerpt", async () => {
    const db = createTestDb();
    const { user, course } = seedBaseData(db);
    const lesson = seedLesson(db, course.id);
    const question = addComment(db, {
      userId: user.id,
      lessonId: lesson.id,
      body: "word ".repeat(100),
    });
    const { sent, transport } = recordingTransport();

    await notifyCommentCreated(question.id, { db, transport });

    const { excerpt } = sent[0].data as { excerpt: string };
    expect(excerpt.length).toBeLessThanOrEqual(120);
    expect(excerpt.endsWith("…")).toBe(true);
  });
});

describe("notifyEnrollmentCreated", () => {
  it("tells the course's Instructor who enrolled", async () => {
    const db = createTestDb();
    const { user, course } = seedBaseData(db);
    const enrollment = db
      .insert(schema.enrollments)
      .values({ userId: user.id, courseId: course.id })
      .returning()
      .get();
    const { sent, transport } = recordingTransport();

    await notifyEnrollmentCreated(enrollment.id, { db, transport });

    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe("enrollment-created");
    expect(emails(sent[0])).toEqual(["instructor@example.com"]);
    expect(sent[0].actor?.name).toBe("Test User");
    expect(sent[0].data).toEqual({
      course_title: "Test Course",
      course_id: course.id,
    });
  });
});

function seedTeamLicence(
  db: ReturnType<typeof createTestDb>,
  buyerId: number,
  courseId: number,
  seats: number
) {
  const purchase = db
    .insert(schema.purchases)
    .values({ userId: buyerId, courseId, amountPaid: 7900 * seats })
    .returning()
    .get();
  const team = db.insert(schema.teams).values({}).returning().get();
  db.insert(schema.teamMembers)
    .values({ teamId: team.id, userId: buyerId, role: schema.TeamMemberRole.Admin })
    .run();
  const coupons = Array.from({ length: seats }, (_, i) =>
    db
      .insert(schema.coupons)
      .values({ teamId: team.id, courseId, purchaseId: purchase.id, code: `SEAT-${i}` })
      .returning()
      .get()
  );
  return { purchase, team, coupons };
}

describe("notifySeatClaimed", () => {
  it("tells the Team Admin who claimed a Seat and how many are claimed", async () => {
    const db = createTestDb();
    const { user, course } = seedBaseData(db);
    const teamAdmin = db
      .insert(schema.users)
      .values({ name: "Tia Lead", email: "tia@example.com", role: schema.UserRole.Student })
      .returning()
      .get();
    const { coupons } = seedTeamLicence(db, teamAdmin.id, course.id, 3);
    db.update(schema.coupons)
      .set({ redeemedByUserId: user.id, redeemedAt: new Date().toISOString() })
      .where(eq(schema.coupons.id, coupons[0].id))
      .run();
    const { sent, transport } = recordingTransport();

    await notifySeatClaimed(coupons[0].id, { db, transport });

    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe("seat-claimed");
    expect(emails(sent[0])).toEqual(["tia@example.com"]);
    expect(sent[0].actor?.name).toBe("Test User");
    expect(sent[0].data).toEqual({
      course_title: "Test Course",
      seats_claimed: 1,
      seats_total: 3,
    });
  });
});

describe("notifyPurchaseReceipt", () => {
  it("emails the buyer a receipt for an Individual Purchase", async () => {
    const db = createTestDb();
    const { user, course } = seedBaseData(db);
    const purchase = db
      .insert(schema.purchases)
      .values({
        userId: user.id,
        courseId: course.id,
        amountPaid: 4900,
        createdAt: "2026-11-13T15:30:00.000Z",
      })
      .returning()
      .get();
    const { sent, transport } = recordingTransport();

    await notifyPurchaseReceipt(purchase.id, { db, transport });

    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe("purchase-receipt");
    expect(emails(sent[0])).toEqual(["test@example.com"]);
    expect(sent[0].data).toEqual({
      course_title: "Test Course",
      course_slug: "test-course",
      amount: "$49.00",
      purchased_on: "13 November 2026",
      seats: null,
    });
  });

  it("counts the Seats on a Team Licence receipt", async () => {
    const db = createTestDb();
    const { user, course } = seedBaseData(db);
    const { purchase } = seedTeamLicence(db, user.id, course.id, 3);
    const { sent, transport } = recordingTransport();

    await notifyPurchaseReceipt(purchase.id, { db, transport });

    expect(sent[0].data).toMatchObject({ amount: "$237.00", seats: 3 });
  });
});

describe("notifyRefundDecided", () => {
  function raiseOne(db: ReturnType<typeof createTestDb>) {
    const { user, course } = seedBaseData(db);
    const admin = addAdmin(db, "Ada Admin", "ada@example.com");
    const purchase = db
      .insert(schema.purchases)
      .values({ userId: user.id, courseId: course.id, amountPaid: 7900 })
      .returning()
      .get();
    db.insert(schema.enrollments)
      .values({ userId: user.id, courseId: course.id })
      .run();
    const raised = raiseRefundRequest(
      db,
      purchase.id,
      user.id,
      "Not for me.",
      new Date()
    );
    if (!raised.ok) throw new Error(raised.error);
    return { admin, refundRequestId: raised.refundRequestId };
  }

  it("tells the buyer their refund was approved, with the amount and note", async () => {
    const db = createTestDb();
    const { admin, refundRequestId } = raiseOne(db);
    const approved = approveRefundRequest(
      db,
      refundRequestId,
      admin.id,
      "Sorry it didn't fit.",
      new Date()
    );
    if (!approved.ok) throw new Error(approved.error);
    const { sent, transport } = recordingTransport();

    await notifyRefundDecided(refundRequestId, { db, transport });

    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe("refund-approved");
    expect(emails(sent[0])).toEqual(["test@example.com"]);
    expect(sent[0].data).toEqual({
      course_title: "Test Course",
      course_slug: "test-course",
      amount: "$79.00",
      note: "Sorry it didn't fit.",
    });
  });

  it("tells the buyer why their refund was declined", async () => {
    const db = createTestDb();
    const { admin, refundRequestId } = raiseOne(db);
    const declined = declineRefundRequest(
      db,
      refundRequestId,
      admin.id,
      "You finished the course.",
      new Date()
    );
    if (!declined.ok) throw new Error(declined.error);
    const { sent, transport } = recordingTransport();

    await notifyRefundDecided(refundRequestId, { db, transport });

    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe("refund-declined");
    expect(sent[0].data).toEqual({
      course_title: "Test Course",
      course_slug: "test-course",
      reason: "You finished the course.",
    });
  });

  it("sends nothing for a Refund Request that is still Open", async () => {
    const db = createTestDb();
    const { refundRequestId } = raiseOne(db);
    const { sent, transport } = recordingTransport();

    await notifyRefundDecided(refundRequestId, { db, transport });

    expect(sent).toEqual([]);
  });
});
