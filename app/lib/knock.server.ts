import { Knock, signUserToken } from "@knocklabs/node";
import { requiredEnv } from "~/lib/env.server";
import {
  CHANNEL_KEYS,
  channelsOf,
  type Channel,
  type ChannelChoices,
} from "~/lib/notification-preferences";
import {
  isNotificationType,
  type NotificationType,
} from "~/lib/notification-types";
import type {
  Delivery,
  NotificationTransport,
  Recipient,
} from "~/lib/notify.server";

// ─── Knock ───
// The one module that talks to Knock (docs/adr/0013). Everything Cadence asks
// of Knock is a Cadence function here: deliver a Notification, keep a
// device's push token, read and change preferences, sign the Feed's user
// token. The rest of the app imports these, never `@knocklabs/node`.
//
// Each piece takes a client object holding just the SDK calls it makes, so
// tests pass a fake. `knockFromEnv` builds them from the environment once,
// when the server starts: without the keys (local dev, tests) a piece is
// null and the app runs without it; in production a missing key stops
// startup.
//
// The Knock recipient id is always `String(user.id)`.

// ─── Notifications ───

// Each Notification type triggers its own workflow, named after the type, and
// Knock checks the recipient's preferences on it. Locked Channels (the
// catalog in app/lib/notification-preferences.ts) live in a second
// `<type>-mandatory` workflow with "Override recipient preferences" on,
// because Knock overrides preferences per workflow, never per step. A type
// whose Channels are all locked (purchase-receipt) overrides preferences on
// its own workflow instead.
export function workflowsFor(type: NotificationType): string[] {
  const { channels, locked } = channelsOf(type);
  const mixed = locked.length > 0 && locked.length < channels.length;
  return mixed ? [type, `${type}-mandatory`] : [type];
}

/** The workflow SDK call we make. */
export type WorkflowClient = {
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

export function knockTransport(knock: WorkflowClient): NotificationTransport {
  return {
    async send({ type, recipients, actor, data }) {
      const body = { recipients, ...(actor && { actor }), data };
      for (const key of workflowsFor(type)) {
        await knock.workflows.trigger(key, body);
      }
    },
  };
}

// ─── Push tokens ───
// Each browser that turns on "Push on this device" gets one FCM token. Knock
// keeps a user's tokens in their FCM channel data and pushes to every one.
//
// Knock's `setChannelData` replaces the whole list, so the browser never
// calls it: it posts its token to /api/push-token and the server merges it in
// here. Read, change, write — two devices registering in the same instant
// could still race, which is acceptable for a per-device switch.

/** The two channel data SDK calls we make. */
export type ChannelDataClient = {
  users: {
    getChannelData(userId: string, channelId: string): Promise<{ data: unknown }>;
    setChannelData(
      userId: string,
      channelId: string,
      body: { data: { tokens: string[] } }
    ): Promise<unknown>;
  };
};

export type PushTokenStore = ReturnType<typeof pushTokens>;

export function pushTokens(knock: ChannelDataClient, channelId: string) {
  async function currentTokens(knockUserId: string): Promise<string[]> {
    try {
      const { data } = await knock.users.getChannelData(knockUserId, channelId);
      return tokensIn(data);
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
  }

  async function update(
    userId: number,
    change: (tokens: string[]) => string[]
  ): Promise<void> {
    const knockUserId = String(userId);
    const before = await currentTokens(knockUserId);
    const after = [...new Set(change(before))];
    if (sameList(before, after)) return;
    await knock.users.setChannelData(knockUserId, channelId, {
      data: { tokens: after },
    });
  }

  return {
    /**
     * Adds this device's token. `replaces` is the token the device had
     * before: browsers rotate tokens, and the old one would only bounce.
     */
    register(
      userId: number,
      token: string,
      { replaces }: { replaces?: string } = {}
    ) {
      return update(userId, (tokens) => [
        ...tokens.filter((existing) => existing !== replaces),
        token,
      ]);
    },

    /** Removes this device's token; the user's other devices keep theirs. */
    unregister(userId: number, token: string) {
      return update(userId, (tokens) =>
        tokens.filter((existing) => existing !== token)
      );
    },
  };
}

function tokensIn(data: unknown): string[] {
  if (typeof data !== "object" || data === null || !("tokens" in data)) {
    return [];
  }
  const { tokens } = data;
  return Array.isArray(tokens)
    ? tokens.filter((token): token is string => typeof token === "string")
    : [];
}

function sameList(a: string[], b: string[]) {
  return a.length === b.length && a.every((token, i) => token === b[i]);
}

// ─── Preferences ───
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

/** The two preference SDK calls we make. */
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
        if (!isNotificationType(type)) continue;
        const channels = channelsFrom(preference);
        if (channels) choices[type] = channels;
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
        workflows: {
          [type]: { channel_types: { [CHANNEL_TYPES[channel]]: on } },
        },
      });
    },
  };
}

function channelsFrom(
  preference: unknown
): Partial<Record<Channel, boolean>> | null {
  if (typeof preference === "boolean") {
    return preference ? null : { push: false, feed: false, email: false };
  }
  if (
    typeof preference !== "object" ||
    preference === null ||
    !("channel_types" in preference)
  ) {
    return null;
  }
  const channelTypes: unknown = preference.channel_types;
  if (typeof channelTypes !== "object" || channelTypes === null) return null;

  const channels: Partial<Record<Channel, boolean>> = {};
  for (const channel of CHANNEL_KEYS) {
    const value: unknown = Reflect.get(channelTypes, CHANNEL_TYPES[channel]);
    if (typeof value === "boolean") channels[channel] = value;
  }
  return Object.keys(channels).length > 0 ? channels : null;
}

// ─── Feed ───
// The bell in the sidebar shows the logged-in user's Knock Feed. Enhanced
// security is on in Knock, so the browser needs a user token signed with
// KNOCK_SIGNING_KEY; Knock rejects Feed requests without one. The app layout
// loader signs a fresh token on every navigation, so the 24-hour expiry never
// bites an active session.

/** What the browser needs to open the logged-in user's Feed. */
export type FeedConfig = {
  publicKey: string;
  feedId: string;
  /** The Knock recipient id, the same one `notify` sends to. */
  userId: string;
  userToken: string;
};

const TOKEN_LIFETIME_SECONDS = 24 * 60 * 60;

type FeedKeys = {
  KNOCK_PUBLIC_API_KEY: string;
  KNOCK_FEED_CHANNEL_ID: string;
  KNOCK_SIGNING_KEY: string;
};

export function knockFeed(keys: FeedKeys | null) {
  return {
    /** The Feed config for the logged-in user, or null for visitors. */
    async forUser(userId: number | null): Promise<FeedConfig | null> {
      if (userId === null || keys === null) return null;
      const knockUserId = String(userId);
      return {
        publicKey: keys.KNOCK_PUBLIC_API_KEY,
        feedId: keys.KNOCK_FEED_CHANNEL_ID,
        userId: knockUserId,
        userToken: await signUserToken(knockUserId, {
          signingKey: keys.KNOCK_SIGNING_KEY,
          expiresInSeconds: TOKEN_LIFETIME_SECONDS,
        }),
      };
    },
  };
}

// ─── Configuration ───

export function knockFromEnv(env: Record<string, string | undefined>) {
  const secret = requiredEnv(
    env,
    ["KNOCK_SECRET_API_KEY"],
    "sends Notifications through Knock"
  );
  const fcm = requiredEnv(
    env,
    ["KNOCK_FCM_CHANNEL_ID"],
    "sends web push through Knock"
  );
  const feed = requiredEnv(
    env,
    ["KNOCK_PUBLIC_API_KEY", "KNOCK_FEED_CHANNEL_ID", "KNOCK_SIGNING_KEY"],
    "shows the Knock Feed"
  );

  const client = secret && new Knock({ apiKey: secret.KNOCK_SECRET_API_KEY });
  return {
    transport: client ? knockTransport(client) : null,
    preferences: client ? knockPreferences(client) : null,
    pushTokens:
      client && fcm ? pushTokens(client, fcm.KNOCK_FCM_CHANNEL_ID) : null,
    feed: knockFeed(feed),
  };
}

// Chosen once, when the server starts, so a missing key fails fast.
const knock = knockFromEnv(process.env);

/** Delivers Notifications through Knock; null sends them to the outbox. */
export const knockNotificationTransport = knock.transport;

/** Notification preferences, or null when Knock isn't set up here. */
export const notificationPreferences = knock.preferences;

/** Each user's push tokens, or null when push isn't set up here. */
export const pushTokenStore = knock.pushTokens;

/** The Feed config for the logged-in user, or null for visitors. */
export const feedConfigFor = knock.feed.forUser;

// ─── Helpers ───

function isNotFound(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 404
  );
}
