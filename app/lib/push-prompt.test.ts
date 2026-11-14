import { describe, expect, it } from "vitest";
import {
  dismissPushPrompt,
  pushPrompt,
  readPushPromptHistory,
  type PushPromptInput,
} from "./push-prompt";
import type { PushDevice } from "./push-switch";

const chrome: PushDevice = {
  supportsPush: true,
  isIos: false,
  isStandalone: false,
  permission: "default",
  registered: false,
};

const now = Date.UTC(2026, 10, 13);

const student: PushPromptInput = {
  moment: "refund-requested",
  role: "student",
  device: chrome,
  history: { dismissals: 0, lastDismissedAt: null },
  now,
};

describe("pushPrompt", () => {
  it("asks a Student who has never been asked to turn on push", () => {
    expect(pushPrompt(student)).toEqual({ kind: "turn-on" });
  });

  it("never asks a Platform Admin", () => {
    expect(pushPrompt({ ...student, role: "admin" })).toEqual({ kind: "none" });
  });

  it("stays silent once the browser has denied permission", () => {
    expect(
      pushPrompt({ ...student, device: { ...chrome, permission: "denied" } })
    ).toEqual({ kind: "none" });
  });

  it("stays silent when push is already on for this device", () => {
    expect(
      pushPrompt({
        ...student,
        device: { ...chrome, permission: "granted", registered: true },
      })
    ).toEqual({ kind: "none" });
  });

  it("asks when the browser allows push but this user has no token here", () => {
    expect(
      pushPrompt({ ...student, device: { ...chrome, permission: "granted" } })
    ).toEqual({ kind: "turn-on" });
  });

  it("stays silent on a browser without web push", () => {
    expect(
      pushPrompt({ ...student, device: { ...chrome, supportsPush: false } })
    ).toEqual({ kind: "none" });
  });

  describe("after Not now", () => {
    const day = 24 * 60 * 60 * 1000;
    const dismissedOnce = { dismissals: 1, lastDismissedAt: now - 13 * day };

    it("waits two weeks before asking again", () => {
      expect(pushPrompt({ ...student, history: dismissedOnce })).toEqual({
        kind: "none",
      });
    });

    it("asks again at the next moment after two weeks", () => {
      expect(
        pushPrompt({
          ...student,
          history: { dismissals: 1, lastDismissedAt: now - 14 * day },
        })
      ).toEqual({ kind: "turn-on" });
    });

    it("never asks again after the second dismissal", () => {
      expect(
        pushPrompt({
          ...student,
          history: { dismissals: 2, lastDismissedAt: now - 365 * day },
        })
      ).toEqual({ kind: "none" });
    });

    it("backs off the Home Screen card the same way", () => {
      expect(
        pushPrompt({
          ...student,
          device: { ...chrome, supportsPush: false, isIos: true },
          history: dismissedOnce,
        })
      ).toEqual({ kind: "none" });
    });
  });

  describe("the instructor-area banner", () => {
    const instructor: PushPromptInput = {
      ...student,
      moment: "instructor-area",
      role: "instructor",
    };

    it("asks an Instructor", () => {
      expect(pushPrompt(instructor)).toEqual({ kind: "turn-on" });
    });

    it("is only for Instructors", () => {
      expect(pushPrompt({ ...instructor, role: "student" })).toEqual({
        kind: "none",
      });
    });

    it("never returns once dismissed", () => {
      expect(
        pushPrompt({
          ...instructor,
          history: { dismissals: 1, lastDismissedAt: now - 365 * 86400000 },
        })
      ).toEqual({ kind: "none" });
    });
  });

  it("counts Not now taps: the second one ends the asking", () => {
    const once = dismissPushPrompt(student.history, now);
    expect(once).toEqual({ dismissals: 1, lastDismissedAt: now });
    const later = now + 15 * 86400000;
    expect(pushPrompt({ ...student, history: once, now: later })).toEqual({
      kind: "turn-on",
    });
    const twice = dismissPushPrompt(once, later);
    expect(
      pushPrompt({ ...student, history: twice, now: later + 30 * 86400000 })
    ).toEqual({ kind: "none" });
  });

  describe("on iOS", () => {
    const iosSafari: PushDevice = {
      ...chrome,
      supportsPush: false,
      isIos: true,
    };

    it("shows the Home Screen card in Safari outside a Home Screen app", () => {
      expect(pushPrompt({ ...student, device: iosSafari })).toEqual({
        kind: "add-to-home-screen",
      });
    });

    it("shows the normal card once Cadence is opened from the Home Screen", () => {
      expect(
        pushPrompt({
          ...student,
          device: { ...iosSafari, supportsPush: true, isStandalone: true },
        })
      ).toEqual({ kind: "turn-on" });
    });
  });
});

describe("readPushPromptHistory", () => {
  it("reads what was stored", () => {
    expect(
      readPushPromptHistory({ dismissals: 1, lastDismissedAt: 1000 })
    ).toEqual({ dismissals: 1, lastDismissedAt: 1000 });
  });

  it("treats missing or garbled storage as never dismissed", () => {
    const fresh = { dismissals: 0, lastDismissedAt: null };
    expect(readPushPromptHistory(undefined)).toEqual(fresh);
    expect(readPushPromptHistory("nonsense")).toEqual(fresh);
    expect(readPushPromptHistory({ dismissals: "2" })).toEqual(fresh);
  });
});
