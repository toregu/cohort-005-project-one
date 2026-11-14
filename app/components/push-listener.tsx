import { useEffect, useMemo } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import {
  NAVIGATE_MESSAGE,
  forgetOtherPushUsers,
  listenForPush,
  onPushChanged,
} from "~/lib/push.client";
import type { PushClientConfig } from "~/lib/push.server";

/**
 * Mounted once in the app layout. With push on for this device and a tab
 * focused, the browser shows nothing, so a push becomes a toast here. It also
 * follows clicks on OS notifications, which the service worker passes to an
 * open tab, with React Router.
 */
export function PushListener({
  config: loadedConfig,
  userId,
}: {
  config: PushClientConfig | null;
  userId: number | null;
}) {
  const navigate = useNavigate();
  // The layout loader hands over a new object on every navigation; only
  // re-subscribe when the config itself changes.
  const configKey = JSON.stringify(loadedConfig);
  const config = useMemo(() => loadedConfig, [configKey]);

  // After logout or a user switch the server has removed the previous user's
  // token, so this browser forgets it too.
  useEffect(() => forgetOtherPushUsers(userId), [userId]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    function follow(event: MessageEvent) {
      const message: unknown = event.data;
      if (
        typeof message === "object" &&
        message !== null &&
        "type" in message &&
        message.type === NAVIGATE_MESSAGE &&
        "url" in message &&
        typeof message.url === "string"
      ) {
        navigate(message.url);
      }
    }
    navigator.serviceWorker.addEventListener("message", follow);
    return () => navigator.serviceWorker.removeEventListener("message", follow);
  }, [navigate]);

  useEffect(() => {
    if (!config || userId === null) return;
    if (!("serviceWorker" in navigator) || !("Notification" in window)) return;

    let stop = () => {};
    let cancelled = false;

    async function listen() {
      stop();
      if (!config || userId === null) return;
      try {
        const unsubscribe = await listenForPush(config, userId, (payload) => {
          const url = payload.data?.url;
          toast(payload.notification?.title ?? "New notification", {
            description: payload.notification?.body,
            ...(url && {
              action: { label: "Open", onClick: () => navigate(url) },
            }),
          });
        });
        if (cancelled) unsubscribe();
        else stop = unsubscribe;
      } catch (error) {
        console.error("Could not listen for push", error);
      }
    }

    listen();
    const stopWatching = onPushChanged(listen);
    return () => {
      cancelled = true;
      stopWatching();
      stop();
    };
  }, [config, userId, navigate]);

  return null;
}
