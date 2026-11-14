import type { NotificationType } from "~/lib/notification-types";

// ─── Notification preferences ───
// The matrix on /settings: a row per Notification that *can* reach the person,
// grouped by topic, and a cell per Channel. Rows depend on who the person is,
// not on what they've done, so a Student with no Purchases still sees theirs.
//
// Some cells are locked: Knock always delivers that Channel (see the
// `-mandatory` workflows in app/lib/knock.server.ts), so the cell shows why
// instead of a checkbox, and `preferenceChange` refuses to change it.

/** Every Channel, in the matrix's column order. */
export const CHANNEL_KEYS = ["push", "feed", "email"] as const;
export type Channel = (typeof CHANNEL_KEYS)[number];

const CHANNEL_LABELS: Record<Channel, string> = {
  push: "Push",
  feed: "Feed",
  email: "Email",
};

export const CHANNELS = CHANNEL_KEYS.map((key) => ({
  key,
  label: CHANNEL_LABELS[key],
}));

export type PreferenceViewer = {
  role: "student" | "instructor" | "admin";
  isTeamAdmin: boolean;
};

type Audience = "student" | "instructor" | "teamAdmin" | "platformAdmin";

type CatalogEntry = {
  type: NotificationType;
  title: string;
  description: string;
  group: string;
  audience: Audience;
  channels: Channel[];
  /** Channels Knock always delivers, with the reason shown on hover. */
  locked: Partial<Record<Channel, string>>;
};

// One entry per Notification type, in the order the matrix shows them. Its
// locked Channels also decide which Knock workflows the type triggers
// (`workflowsFor` in app/lib/knock.server.ts).
const CATALOG: CatalogEntry[] = [
  {
    type: "refund-approved",
    title: "Refund approved",
    description: "A Platform Admin approved your Refund Request.",
    group: "Purchases & refunds",
    audience: "student",
    channels: ["push", "feed", "email"],
    locked: {
      email: "We always email you when money moves or access ends.",
    },
  },
  {
    type: "refund-declined",
    title: "Refund declined",
    description: "A Platform Admin declined your Refund Request.",
    group: "Purchases & refunds",
    audience: "student",
    channels: ["push", "feed", "email"],
    locked: { email: "We always email you the outcome of a Refund Request." },
  },
  {
    type: "purchase-receipt",
    title: "Purchase receipt",
    description: "Your receipt after buying a course.",
    group: "Purchases & refunds",
    audience: "student",
    channels: ["email"],
    locked: { email: "A paid purchase always gets an emailed receipt." },
  },
  {
    type: "comment-replied",
    title: "Reply to your Comment",
    description: "Someone replied to a Comment you posted on a lesson.",
    group: "Comments",
    audience: "student",
    channels: ["push", "feed"],
    locked: {},
  },
  {
    type: "comment-posted",
    title: "New Comment on your course",
    description: "A Student posted a new Comment on one of your lessons.",
    group: "Your courses",
    audience: "instructor",
    channels: ["push", "feed"],
    locked: {},
  },
  {
    type: "enrollment-created",
    title: "New Enrollment",
    description: "Someone enrolled in one of your courses.",
    group: "Your courses",
    audience: "instructor",
    channels: ["feed"],
    locked: {},
  },
  {
    type: "seat-claimed",
    title: "Seat claimed",
    description: "Someone claimed a Seat on your Team Licence.",
    group: "Your team",
    audience: "teamAdmin",
    channels: ["feed"],
    locked: {},
  },
  {
    type: "refund-request-opened",
    title: "New Open Refund Request",
    description: "A buyer raised a Refund Request that needs deciding.",
    group: "Platform",
    audience: "platformAdmin",
    channels: ["feed", "email"],
    locked: {
      feed: "Every Platform Admin sees new Refund Requests in the Feed, so none goes unseen.",
    },
  },
];

/** The Channels a Notification type uses, and which of them are locked. */
export function channelsOf(type: NotificationType): {
  channels: Channel[];
  locked: Channel[];
} {
  const entry = CATALOG.find((candidate) => candidate.type === type);
  if (!entry) return { channels: [], locked: [] };
  return {
    channels: entry.channels,
    locked: entry.channels.filter((channel) => entry.locked[channel]),
  };
}

function audiencesOf(viewer: PreferenceViewer): Set<Audience> {
  if (viewer.role === "admin") return new Set(["platformAdmin"]);
  const audiences = new Set<Audience>(["student"]);
  if (viewer.role === "instructor") audiences.add("instructor");
  if (viewer.isTeamAdmin) audiences.add("teamAdmin");
  return audiences;
}

function visibleEntries(viewer: PreferenceViewer) {
  const audiences = audiencesOf(viewer);
  return CATALOG.filter((entry) => audiences.has(entry.audience));
}

/** What the person has chosen, per Notification and Channel. Unset means on. */
export type ChannelChoices = Partial<
  Record<NotificationType, Partial<Record<Channel, boolean>>>
>;

export type PreferenceCell =
  | { kind: "unused" }
  | { kind: "locked"; reason: string }
  | { kind: "choice"; on: boolean };

export type PreferenceRow = {
  type: NotificationType;
  title: string;
  description: string;
  cells: Record<Channel, PreferenceCell>;
};

export type PreferenceGroup = { title: string; rows: PreferenceRow[] };

export function preferenceMatrix(
  viewer: PreferenceViewer,
  choices: ChannelChoices
): PreferenceGroup[] {
  const groups: PreferenceGroup[] = [];
  for (const entry of visibleEntries(viewer)) {
    let group = groups.find((existing) => existing.title === entry.group);
    if (!group) {
      group = { title: entry.group, rows: [] };
      groups.push(group);
    }
    group.rows.push({
      type: entry.type,
      title: entry.title,
      description: entry.description,
      cells: {
        push: cellFor(entry, "push", choices),
        feed: cellFor(entry, "feed", choices),
        email: cellFor(entry, "email", choices),
      },
    });
  }
  return groups;
}

function cellFor(
  entry: CatalogEntry,
  channel: Channel,
  choices: ChannelChoices
): PreferenceCell {
  if (!entry.channels.includes(channel)) return { kind: "unused" };
  const reason = entry.locked[channel];
  if (reason) return { kind: "locked", reason };
  return { kind: "choice", on: choices[entry.type]?.[channel] ?? true };
}

/**
 * Whether the person may turn this Channel on or off: only optional Channels
 * on Notifications that can reach them. The settings action checks this
 * before writing to Knock.
 */
export function canChange(
  viewer: PreferenceViewer,
  type: NotificationType,
  channel: Channel
): boolean {
  const entry = visibleEntries(viewer).find(
    (candidate) => candidate.type === type
  );
  return !!entry && cellFor(entry, channel, {}).kind === "choice";
}
