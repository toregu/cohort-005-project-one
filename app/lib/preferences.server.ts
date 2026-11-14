import { Knock } from "@knocklabs/node";
import type { NotificationType } from "~/lib/notify.server";
import type {
  Channel,
  ChannelChoices,
} from "~/lib/notification-preferences";

// ─── Preferences in Knock ───
// A person's Notification preferences live only in Knock (spec §7), in their
// "default" preference set, as `workflows.<type>.channel_types.<channel type>`.
// Knock checks them on every channel step, so turning a cell off really stops
// that Channel. Locked Channels sit in workflows that override preferences,
// so whatever is stored here can't silence them.
//
// Unset means on: Knock treats a missing preference as true.

const CHANNEL_TYPES: Record<Channel, string> = {
  push: "push",
  feed: "in_app_feed",
  email: "email",
};

type WorkflowPreference =
  | boolean
  | { channel_types?: Record<string, unknown> | null }
  | null
  | undefined;

/** The two Knock SDK calls we make, so tests can pass a fake client. */
export type PreferencesClient = {
  users: {
    getPreferences(
      userId: string,
      setId: string
    ): Promise<{ workflows?: Record<string, unknown> | null }>;
    setPreferences(
      userId: string,
      setId: string,
      body: {
        __persistence_strategy__: "merge";
        workflows: Record<string, { channel_types: Record<string, boolean> }>;
      }
    ): Promise<unknown>;
  };
};

export type NotificationPreferences = ReturnType<typeof knockPreferences>;

export function knockPreferences(knock: PreferencesClient) {
  return {
    /** The person's choices; empty when Knock has never seen them. */
    async read(userId: number): Promise<ChannelChoices> {
      let workflows: Record<string, unknown>;
      try {
        const set = await knock.users.getPreferences(String(userId), "default");
        workflows = set.workflows ?? {};
      } catch (error) {
        if (isNotFound(error)) return {};
        throw error;
      }

      const choices: ChannelChoices = {};
      for (const [type, preference] of Object.entries(workflows)) {
        const channels = channelsFrom(preference as WorkflowPreference);
        if (channels) choices[type as NotificationType] = channels;
      }
      return choices;
    },

    /** Turns one Channel on or off for one Notification, keeping the rest. */
    async set(
      userId: number,
      type: NotificationType,
      channel: Channel,
      on: boolean
    ): Promise<void> {
      await knock.users.setPreferences(String(userId), "default", {
        __persistence_strategy__: "merge",
        workflows: { [type]: { channel_types: { [CHANNEL_TYPES[channel]]: on } } },
      });
    },
  };
}

function channelsFrom(
  preference: WorkflowPreference
): Partial<Record<Channel, boolean>> | null {
  if (typeof preference === "boolean") {
    return preference ? null : { push: false, feed: false, email: false };
  }
  const channelTypes = preference?.channel_types;
  if (!channelTypes) return null;

  const channels: Partial<Record<Channel, boolean>> = {};
  for (const [channel, channelType] of Object.entries(CHANNEL_TYPES)) {
    const value = channelTypes[channelType];
    if (typeof value === "boolean") channels[channel as Channel] = value;
  }
  return Object.keys(channels).length > 0 ? channels : null;
}

function isNotFound(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 404
  );
}

// ─── Configuration ───
// Without KNOCK_SECRET_API_KEY (local dev, tests) there are no preferences
// and the card says so. Production can't start without it: notify.server.ts
// already fails fast on the same key.

export function preferencesFromEnv(
  env: Record<string, string | undefined>
): NotificationPreferences | null {
  const secretKey = env.KNOCK_SECRET_API_KEY;
  return secretKey ? knockPreferences(new Knock({ apiKey: secretKey })) : null;
}

// Chosen once, when the server starts.
const preferences = preferencesFromEnv(process.env);

/** Knock-backed Notification preferences, or null when Knock isn't set up. */
export function notificationPreferences() {
  return preferences;
}
