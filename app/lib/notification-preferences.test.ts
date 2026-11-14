import { describe, expect, it } from "vitest";
import { canChange, preferenceMatrix } from "./notification-preferences";

const student = { role: "student", isTeamAdmin: false } as const;
const instructor = { role: "instructor", isTeamAdmin: false } as const;
const teamAdmin = { role: "student", isTeamAdmin: true } as const;
const platformAdmin = { role: "admin", isTeamAdmin: false } as const;

function rowTypes(matrix: ReturnType<typeof preferenceMatrix>) {
  return matrix.flatMap((group) => group.rows.map((row) => row.type));
}

describe("preferenceMatrix rows", () => {
  it("shows a Student their four rows, grouped by topic", () => {
    const matrix = preferenceMatrix(student, {});

    expect(matrix.map((group) => group.title)).toEqual([
      "Purchases & refunds",
      "Comments",
    ]);
    expect(rowTypes(matrix)).toEqual([
      "refund-approved",
      "refund-declined",
      "purchase-receipt",
      "comment-replied",
    ]);
  });

  it("adds new Comment and new Enrollment for an Instructor", () => {
    expect(rowTypes(preferenceMatrix(instructor, {}))).toEqual([
      "refund-approved",
      "refund-declined",
      "purchase-receipt",
      "comment-replied",
      "comment-posted",
      "enrollment-created",
    ]);
  });

  it("adds Seat claimed for a Team Admin", () => {
    expect(rowTypes(preferenceMatrix(teamAdmin, {}))).toEqual([
      "refund-approved",
      "refund-declined",
      "purchase-receipt",
      "comment-replied",
      "seat-claimed",
    ]);
  });

  it("shows a Platform Admin only New Open Refund Request", () => {
    const matrix = preferenceMatrix(platformAdmin, {});

    expect(matrix.map((group) => group.title)).toEqual(["Platform"]);
    expect(rowTypes(matrix)).toEqual(["refund-request-opened"]);
  });
});

describe("preferenceMatrix cells", () => {
  function row(matrix: ReturnType<typeof preferenceMatrix>, type: string) {
    const found = matrix
      .flatMap((group) => group.rows)
      .find((candidate) => candidate.type === type);
    if (!found) throw new Error(`No ${type} row`);
    return found;
  }

  it("marks a Channel the Notification never uses as unused", () => {
    const receipt = row(preferenceMatrix(student, {}), "purchase-receipt");

    expect(receipt.cells.push).toEqual({ kind: "unused" });
    expect(receipt.cells.feed).toEqual({ kind: "unused" });
  });

  it("locks Email for refund decisions and receipts, with a reason", () => {
    const matrix = preferenceMatrix(student, {});

    for (const type of ["refund-approved", "refund-declined", "purchase-receipt"]) {
      expect(row(matrix, type).cells.email).toMatchObject({
        kind: "locked",
        reason: expect.stringMatching(/\w/),
      });
    }
  });

  it("locks Feed for New Open Refund Request but leaves its Email optional", () => {
    const opened = row(preferenceMatrix(platformAdmin, {}), "refund-request-opened");

    expect(opened.cells.feed.kind).toBe("locked");
    expect(opened.cells.email).toEqual({ kind: "choice", on: true });
  });

  it("shows a Channel as on until the person turns it off", () => {
    const matrix = preferenceMatrix(student, {
      "comment-replied": { feed: false },
    });

    expect(row(matrix, "comment-replied").cells).toEqual({
      push: { kind: "choice", on: true },
      feed: { kind: "choice", on: false },
      email: { kind: "unused" },
    });
  });

  it("keeps a locked cell locked even when a preference says off", () => {
    const matrix = preferenceMatrix(student, {
      "refund-approved": { email: false },
    });

    expect(row(matrix, "refund-approved").cells.email.kind).toBe("locked");
  });
});

describe("canChange", () => {
  it("lets a person change an optional Channel on one of their rows", () => {
    expect(canChange(student, "comment-replied", "feed")).toBe(true);
    expect(canChange(platformAdmin, "refund-request-opened", "email")).toBe(true);
  });

  it("refuses a locked Channel", () => {
    expect(canChange(student, "refund-approved", "email")).toBe(false);
    expect(canChange(platformAdmin, "refund-request-opened", "feed")).toBe(false);
  });

  it("refuses a Channel the Notification never uses", () => {
    expect(canChange(student, "comment-replied", "email")).toBe(false);
  });

  it("refuses a Notification that can't reach the person", () => {
    expect(canChange(student, "comment-posted", "feed")).toBe(false);
    expect(canChange(platformAdmin, "comment-replied", "feed")).toBe(false);
  });
});
