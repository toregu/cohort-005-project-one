import "@knocklabs/react/dist/index.css";
import "~/knock-theme.css";
import {
  KnockFeedProvider,
  KnockProvider,
  NotificationFeedPopover,
  NotificationIconButton,
  useKnockFeed,
  type NotificationCellProps,
} from "@knocklabs/react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { FeedConfig } from "~/lib/knock.server";

type FeedItem = Parameters<
  NonNullable<NotificationCellProps["onItemClick"]>
>[0];

/**
 * The bell in the sidebar's top strip: an unseen-count badge and Knock's Feed
 * popover. The Feed renders only in the browser, so the bell appears just
 * after hydration. Logged-out visitors (config null) get no bell.
 */
export function FeedBell({ config }: { config: FeedConfig | null }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  if (!config || !mounted) return null;

  return (
    <KnockProvider
      apiKey={config.publicKey}
      user={{ id: config.userId }}
      userToken={config.userToken}
    >
      {/* Always "light": Cadence's own tokens do dark mode (knock-theme.css). */}
      <KnockFeedProvider feedId={config.feedId} colorMode="light">
        <BellPopover />
      </KnockFeedProvider>
    </KnockProvider>
  );
}

function BellPopover() {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const { feedClient } = useKnockFeed();

  // Opening the popover marks everything seen (Knock's default), which clears
  // the badge. Clicking an item marks it read and follows its link in-app.
  function openItem(item: FeedItem) {
    feedClient.markAsRead(item);
    setOpen(false);
    const url = inAppPath(actionUrl(item));
    if (url) navigate(url);
  }

  return (
    <>
      <NotificationIconButton
        ref={buttonRef}
        onClick={() => setOpen(!open)}
        badgeCountType="unseen"
      />
      <NotificationFeedPopover
        buttonRef={buttonRef}
        isVisible={open}
        onClose={() => setOpen(false)}
        placement="right-start"
        onNotificationClick={openItem}
      />
    </>
  );
}

function actionUrl(item: FeedItem): string | undefined {
  for (const block of item.blocks) {
    if (block.name === "action_url" && "rendered" in block) {
      return block.rendered;
    }
  }
  return undefined;
}

/**
 * Every Feed link points into Cadence, so keep only its path: an absolute link
 * built from another app_url (say, production's) still navigates in-app.
 */
function inAppPath(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return undefined;
  }
}
