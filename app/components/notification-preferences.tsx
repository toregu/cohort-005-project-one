import { useEffect, useState } from "react";
import { useFetcher } from "react-router";
import { toast } from "sonner";
import { Lock } from "lucide-react";
import { Card, CardContent, CardHeader } from "~/components/ui/card";
import { PushSwitch } from "~/components/push-switch";
import { onPushChanged, readPushDevice } from "~/lib/push.client";
import { pushSwitchState } from "~/lib/push-switch";
import type { PushClientConfig } from "~/lib/push.server";
import {
  CHANNELS,
  type Channel,
  type PreferenceCell,
  type PreferenceGroup,
  type PreferenceRow,
} from "~/lib/notification-preferences";

/** The intent the /settings action handles for one cell. */
export const PREFERENCE_INTENT = "notification-preference";

/**
 * The "Notifications" card on /settings: "Push on this device" above a matrix
 * of Notifications (rows, grouped by topic) and Channels (columns). Each
 * change is saved to Knock straight away. `groups` is null when the
 * preferences couldn't be read (Knock not set up, or unreachable).
 */
export function NotificationPreferences({
  groups,
  push,
  userId,
}: {
  groups: PreferenceGroup[] | null;
  push: PushClientConfig | null;
  userId: number;
}) {
  const pushOnHere = usePushOnThisDevice(push, userId);

  return (
    <Card id="notifications" className="mt-8 max-w-3xl scroll-mt-8">
      <CardHeader>
        <h2 className="text-lg font-semibold">Notifications</h2>
        <p className="text-sm text-muted-foreground">
          Choose how Cadence reaches you about each kind of Notification.
        </p>
      </CardHeader>
      <CardContent>
        <div className="rounded-md border p-3">
          <PushSwitch config={push} userId={userId} />
        </div>
        {groups ? (
          <PreferenceTable groups={groups} dimPush={pushOnHere === false} />
        ) : (
          <p className="mt-6 text-sm text-muted-foreground" role="status">
            Notification preferences aren't available right now.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** True or false once the browser is read; null before hydration. */
function usePushOnThisDevice(push: PushClientConfig | null, userId: number) {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    const read = () =>
      setOn(
        push !== null &&
          pushSwitchState(readPushDevice(userId)).kind === "on"
      );
    read();
    return onPushChanged(read);
  }, [push, userId]);
  return on;
}

function PreferenceTable({
  groups,
  dimPush,
}: {
  groups: PreferenceGroup[];
  dimPush: boolean;
}) {
  return (
    <>
      <div className="mt-6 overflow-x-auto">
        <table className="w-full min-w-[28rem] text-sm">
          <thead>
            <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
              <th scope="col" className="py-2 font-medium">
                Notification
              </th>
              {CHANNELS.map((channel) => (
                <th
                  key={channel.key}
                  scope="col"
                  className={`w-20 py-2 text-center font-medium ${
                    channel.key === "push" && dimPush ? "opacity-40" : ""
                  }`}
                  title={
                    channel.key === "push" && dimPush
                      ? "Push is off on this device. Your choices still apply to your other devices."
                      : undefined
                  }
                >
                  {channel.label}
                </th>
              ))}
            </tr>
          </thead>
          {groups.map((group) => (
            <tbody key={group.title}>
              <tr>
                <th
                  scope="colgroup"
                  colSpan={CHANNELS.length + 1}
                  className="pb-1 pt-4 text-left text-xs font-semibold text-muted-foreground"
                >
                  {group.title}
                </th>
              </tr>
              {group.rows.map((row) => (
                <tr key={row.type} className="border-b last:border-0">
                  <th scope="row" className="py-3 pr-4 text-left font-normal">
                    <span className="block font-medium">{row.title}</span>
                    <span className="block text-xs text-muted-foreground">
                      {row.description}
                    </span>
                  </th>
                  {CHANNELS.map((channel) => (
                    <td
                      key={channel.key}
                      className={`text-center ${
                        channel.key === "push" && dimPush ? "opacity-40" : ""
                      }`}
                    >
                      <Cell
                        row={row}
                        channel={channel.key}
                        label={channel.label}
                        cell={row.cells[channel.key]}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
      <p className="mt-4 flex items-center gap-1 text-xs text-muted-foreground">
        <Lock className="size-3" aria-hidden /> Locked Channels can't be turned
        off. Hover for why.
      </p>
    </>
  );
}

function Cell({
  row,
  channel,
  label,
  cell,
}: {
  row: PreferenceRow;
  channel: Channel;
  label: string;
  cell: PreferenceCell;
}) {
  if (cell.kind === "unused") {
    return (
      <span className="text-muted-foreground/50">
        <span aria-hidden>—</span>
        <span className="sr-only">
          {row.title} is never sent by {label}
        </span>
      </span>
    );
  }
  if (cell.kind === "locked") {
    return (
      <span title={cell.reason} className="inline-flex">
        <Lock className="mx-auto size-4 text-muted-foreground" aria-hidden />
        <span className="sr-only">
          {row.title} by {label} is always on. {cell.reason}
        </span>
      </span>
    );
  }
  return <ChoiceCheckbox row={row} channel={channel} label={label} on={cell.on} />;
}

function ChoiceCheckbox({
  row,
  channel,
  label,
  on,
}: {
  row: PreferenceRow;
  channel: Channel;
  label: string;
  on: boolean;
}) {
  const fetcher = useFetcher<{ preferenceError?: string }>();
  // Show the new value while it saves; the loader's value once it's back.
  const pending = fetcher.formData?.get("on");
  const checked = pending === undefined || pending === null ? on : pending === "true";

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.preferenceError) {
      toast.error(fetcher.data.preferenceError);
    }
  }, [fetcher.state, fetcher.data]);

  return (
    <input
      type="checkbox"
      className="size-4 cursor-pointer accent-[var(--primary)]"
      checked={checked}
      onChange={(event) =>
        fetcher.submit(
          {
            intent: PREFERENCE_INTENT,
            type: row.type,
            channel,
            on: String(event.target.checked),
          },
          { method: "post" }
        )
      }
      aria-label={`${row.title} by ${label}`}
    />
  );
}
