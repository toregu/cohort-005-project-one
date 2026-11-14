import type { UserRole } from "~/db/schema";
import { pushSwitchState, type PushDevice } from "~/lib/push-switch";

// ─── When Cadence asks for push ───
// Cadence asks only right after an action whose outcome a push would deliver
// (a "moment"), with its own inline card first; the browser prompt comes from
// that card's "Turn on" tap. Never on load, signup or login, and never for
// Platform Admins, whose Notifications don't use push.
//
// "Not now" is remembered in this browser: the card returns at the next moment
// only after two weeks, and never after two dismissals. The instructor-area
// banner is shown to Instructors once: one dismissal ends it.
//
// On iOS Safari outside a Home Screen app the same moments show an "Add
// Cadence to your Home Screen" card instead, under the same back-off.

export type PushPromptMoment =
  "refund-requested" | "comment-posted" | "instructor-area";

/** This browser's record of "Not now" taps. */
export type PushPromptHistory = {
  dismissals: number;
  lastDismissedAt: number | null;
};

export type PushPromptInput = {
  moment: PushPromptMoment;
  role: `${UserRole}`;
  device: PushDevice;
  history: PushPromptHistory;
  /** Milliseconds since the epoch. */
  now: number;
};

export type PushPrompt =
  { kind: "none" } | { kind: "turn-on" } | { kind: "add-to-home-screen" };

const TWO_WEEKS = 14 * 24 * 60 * 60 * 1000;
const MAX_DISMISSALS = 2;

export function pushPrompt(input: PushPromptInput): PushPrompt {
  if (input.role === "admin") return { kind: "none" };
  if (input.moment === "instructor-area") {
    if (input.role !== "instructor") return { kind: "none" };
    if (input.history.dismissals > 0) return { kind: "none" };
  }
  if (backingOff(input.history, input.now)) return { kind: "none" };

  const device = pushSwitchState(input.device);
  if (device.kind === "off") return { kind: "turn-on" };
  if (device.kind === "unsupported" && device.addToHomeScreen) {
    return { kind: "add-to-home-screen" };
  }
  // On, blocked by the browser, or no web push at all.
  return { kind: "none" };
}

/** The history after a "Not now" tap at `now`. */
export function dismissPushPrompt(
  history: PushPromptHistory,
  now: number
): PushPromptHistory {
  return { dismissals: history.dismissals + 1, lastDismissedAt: now };
}

/** Reads a stored history; anything unreadable counts as never dismissed. */
export function readPushPromptHistory(stored: unknown): PushPromptHistory {
  if (
    typeof stored === "object" &&
    stored !== null &&
    "dismissals" in stored &&
    typeof stored.dismissals === "number" &&
    "lastDismissedAt" in stored &&
    (typeof stored.lastDismissedAt === "number" ||
      stored.lastDismissedAt === null)
  ) {
    return {
      dismissals: stored.dismissals,
      lastDismissedAt: stored.lastDismissedAt,
    };
  }
  return { dismissals: 0, lastDismissedAt: null };
}

function backingOff(history: PushPromptHistory, now: number): boolean {
  if (history.dismissals >= MAX_DISMISSALS) return true;
  return (
    history.lastDismissedAt !== null &&
    now - history.lastDismissedAt < TWO_WEEKS
  );
}
