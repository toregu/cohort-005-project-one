import { and, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { db as appDb } from "~/db";
import * as schema from "~/db/schema";
import {
  comments,
  coupons,
  courses,
  enrollments,
  lessons,
  modules,
  purchases,
  RefundStatus,
  refunds,
  TeamMemberRole,
  teamMembers,
} from "~/db/schema";
import { formatPrice } from "~/lib/utils";
import {
  notify,
  type CourseData,
  type NotificationTransport,
} from "~/lib/notify.server";

// ─── What each action notifies about ───
// One function per action that looks up the recipients and data for its
// Notification and sends it through `notify`. Actions call them after their
// transaction commits. A failed delivery is logged by `notify`, not thrown.
// The actor is never notified about their own action (`notify` drops them),
// which covers replying to yourself and an Instructor's own Comment.

type Db = BetterSQLite3Database<typeof schema>;
type Deps = { db?: Db; transport?: NotificationTransport };

/** A buyer raised a Refund Request: every Platform Admin hears about it. */
export async function notifyRefundRequestOpened(
  refundRequestId: number,
  { db = appDb, transport }: Deps = {}
) {
  const row = db
    .select({ refund: refunds, purchase: purchases, course: courses })
    .from(refunds)
    .innerJoin(purchases, eq(purchases.id, refunds.purchaseId))
    .innerJoin(courses, eq(courses.id, purchases.courseId))
    .where(eq(refunds.id, refundRequestId))
    .get();
  if (!row) return;

  await notify(
    {
      type: "refund-request-opened",
      to: "platform-admins",
      actor: row.purchase.userId,
      data: {
        course_title: row.course.title,
        amount: formatPrice(row.purchase.amountPaid),
        reason: row.refund.reason,
      },
    },
    { db, transport }
  );
}

/**
 * A Platform Admin approved or declined a Refund Request: the buyer hears the
 * outcome. An Open Refund Request has no outcome yet, so nothing is sent.
 */
export async function notifyRefundDecided(
  refundRequestId: number,
  { db = appDb, transport }: Deps = {}
) {
  const row = db
    .select({ refund: refunds, purchase: purchases, course: courses })
    .from(refunds)
    .innerJoin(purchases, eq(purchases.id, refunds.purchaseId))
    .innerJoin(courses, eq(courses.id, purchases.courseId))
    .where(eq(refunds.id, refundRequestId))
    .get();
  if (!row) return;

  const { refund, purchase, course } = row;
  const to = purchase.userId;
  if (refund.status === RefundStatus.Approved) {
    await notify(
      {
        type: "refund-approved",
        to,
        data: {
          ...courseData(course),
          amount: formatPrice(purchase.amountPaid),
          note: refund.decisionNote,
        },
      },
      { db, transport }
    );
  } else if (refund.status === RefundStatus.Declined) {
    await notify(
      {
        type: "refund-declined",
        to,
        data: { ...courseData(course), reason: refund.decisionNote ?? "" },
      },
      { db, transport }
    );
  }
}

function courseData(course: typeof courses.$inferSelect): CourseData {
  return { course_title: course.title, course_slug: course.slug };
}

const EXCERPT_LENGTH = 100;

function excerpt(body: string) {
  const text = body.replace(/\s+/g, " ").trim();
  if (text.length <= EXCERPT_LENGTH) return text;
  return `${text.slice(0, EXCERPT_LENGTH).trimEnd()}…`;
}

/**
 * A Comment was posted. A Reply tells the Comment's author; a top-level
 * Comment tells the course's Instructor. Nobody hears about their own Comment.
 */
export async function notifyCommentCreated(
  commentId: number,
  { db = appDb, transport }: Deps = {}
) {
  const row = db
    .select({ comment: comments, lesson: lessons, course: courses })
    .from(comments)
    .innerJoin(lessons, eq(lessons.id, comments.lessonId))
    .innerJoin(modules, eq(modules.id, lessons.moduleId))
    .innerJoin(courses, eq(courses.id, modules.courseId))
    .where(eq(comments.id, commentId))
    .get();
  if (!row) return;

  const { comment, lesson, course } = row;
  const data = {
    course_title: course.title,
    lesson_title: lesson.title,
    excerpt: excerpt(comment.body),
    url: `/courses/${course.slug}/lessons/${lesson.id}`,
  };

  if (comment.parentId === null) {
    await notify(
      {
        type: "comment-posted",
        to: course.instructorId,
        actor: comment.userId,
        data,
      },
      { db, transport }
    );
    return;
  }

  const parent = db
    .select()
    .from(comments)
    .where(eq(comments.id, comment.parentId))
    .get();
  if (!parent) return;

  await notify(
    { type: "comment-replied", to: parent.userId, actor: comment.userId, data },
    { db, transport }
  );
}

/**
 * A student enrolled, by Purchase or by claiming a Seat: the course's
 * Instructor hears about it.
 */
export async function notifyEnrollmentCreated(
  enrollmentId: number,
  { db = appDb, transport }: Deps = {}
) {
  const row = db
    .select({ enrollment: enrollments, course: courses })
    .from(enrollments)
    .innerJoin(courses, eq(courses.id, enrollments.courseId))
    .where(eq(enrollments.id, enrollmentId))
    .get();
  if (!row) return;

  await notify(
    {
      type: "enrollment-created",
      to: row.course.instructorId,
      actor: row.enrollment.userId,
      data: { course_title: row.course.title, course_id: row.course.id },
    },
    { db, transport }
  );
}

/**
 * Someone claimed a Seat: the Team Admin hears who, and how many of that
 * Team Licence's Seats are now claimed.
 */
export async function notifySeatClaimed(
  couponId: number,
  { db = appDb, transport }: Deps = {}
) {
  const row = db
    .select({ coupon: coupons, course: courses })
    .from(coupons)
    .innerJoin(courses, eq(courses.id, coupons.courseId))
    .where(eq(coupons.id, couponId))
    .get();
  if (!row || row.coupon.redeemedByUserId === null) return;

  const teamAdmins = db
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(
      and(
        eq(teamMembers.teamId, row.coupon.teamId),
        eq(teamMembers.role, TeamMemberRole.Admin)
      )
    )
    .all()
    .map((member) => member.userId);

  const seats = db
    .select({ redeemedByUserId: coupons.redeemedByUserId })
    .from(coupons)
    .where(eq(coupons.purchaseId, row.coupon.purchaseId))
    .all();

  await notify(
    {
      type: "seat-claimed",
      to: teamAdmins,
      actor: row.coupon.redeemedByUserId,
      data: {
        course_title: row.course.title,
        seats_claimed: seats.filter((s) => s.redeemedByUserId !== null).length,
        seats_total: seats.length,
      },
    },
    { db, transport }
  );
}

/** A Purchase completed: the buyer gets a receipt by email. */
export async function notifyPurchaseReceipt(
  purchaseId: number,
  { db = appDb, transport }: Deps = {}
) {
  const row = db
    .select({ purchase: purchases, course: courses })
    .from(purchases)
    .innerJoin(courses, eq(courses.id, purchases.courseId))
    .where(eq(purchases.id, purchaseId))
    .get();
  if (!row) return;

  // A Team Licence is a Purchase with Seats; an Individual Purchase has none.
  const seats = db
    .select({ id: coupons.id })
    .from(coupons)
    .where(eq(coupons.purchaseId, purchaseId))
    .all().length;

  await notify(
    {
      type: "purchase-receipt",
      to: row.purchase.userId,
      data: {
        ...courseData(row.course),
        amount: formatPrice(row.purchase.amountPaid),
        purchased_on: new Date(row.purchase.createdAt).toLocaleDateString(
          "en-GB",
          { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }
        ),
        seats: seats > 0 ? seats : null,
      },
    },
    { db, transport }
  );
}
