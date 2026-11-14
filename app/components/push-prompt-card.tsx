import { useEffect, useState } from "react";
import { useRouteLoaderData } from "react-router";
import { BellRing, Share, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { readPushDevice, turnOnPush } from "~/lib/push.client";
import {
  dismissPushPrompt,
  pushPrompt,
  readPushPromptHistory,
  type PushPrompt,
  type PushPromptHistory,
  type PushPromptMoment,
} from "~/lib/push-prompt";
import type { loader as appLayoutLoader } from "~/routes/layout.app";
import { cn } from "~/lib/utils";

const COPY: Record<PushPromptMoment, { title: string; body: string }> = {
  "refund-requested": {
    title: "Get push for this refund",
    body: "We'll tell you the moment it's decided.",
  },
  "comment-posted": {
    title: "Get push for replies",
    body: "Get told when someone replies.",
  },
  "instructor-area": {
    title: "Get push for your courses",
    body: "Get told when Students comment on your courses.",
  },
};

/**
 * The inline card that asks for push at a moment. Mounting it is the moment:
 * it decides once, in the browser, whether to show (see push-prompt.ts).
 * "Turn on" asks the browser from that tap; "Not now" backs off.
 */
export function PushPromptCard({
  moment,
  className,
  onClose,
}: {
  moment: PushPromptMoment;
  className?: string;
  /** Called after "Turn on" or "Not now". */
  onClose?: () => void;
}) {
  const layout =
    useRouteLoaderData<typeof appLayoutLoader>("routes/layout.app");
  const config = layout?.push ?? null;
  const user = layout?.currentUser ?? null;
  const [prompt, setPrompt] = useState<PushPrompt>({ kind: "none" });
  const [busy, setBusy] = useState(false);

  // Decided once per mount: a later state change must not make it pop up.
  useEffect(() => {
    if (!config || !user) return;
    setPrompt(
      pushPrompt({
        moment,
        role: user.role,
        device: readPushDevice(user.id),
        history: readHistory(moment),
        now: Date.now(),
      })
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moment]);

  if (prompt.kind === "none" || !config || !user) return null;

  function close() {
    setPrompt({ kind: "none" });
    onClose?.();
  }

  function notNow() {
    writeHistory(moment, dismissPushPrompt(readHistory(moment), Date.now()));
    close();
  }

  async function turnOn() {
    if (!config || !user) return;
    setBusy(true);
    try {
      const permission = await turnOnPush(config, user.id);
      if (permission === "granted")
        toast.success("Push is on for this device.");
      close();
    } catch (error) {
      console.error(error);
      toast.error("Couldn't turn on push here.");
    } finally {
      setBusy(false);
    }
  }

  const banner = moment === "instructor-area";

  return (
    <section
      aria-label={
        prompt.kind === "turn-on"
          ? "Turn on push"
          : "Add Cadence to Home Screen"
      }
      className={cn(
        "relative flex gap-3 rounded-lg border border-primary/30 bg-primary/5 p-4 text-sm",
        className
      )}
    >
      <BellRing className="mt-0.5 size-5 shrink-0 text-primary" />
      <div className="flex-1 space-y-2">
        {prompt.kind === "turn-on" ? (
          <>
            <p className="font-medium">{COPY[moment].title}</p>
            <p className="text-muted-foreground">{COPY[moment].body}</p>
            <div className="flex gap-2 pt-1">
              <Button size="sm" onClick={turnOn} disabled={busy}>
                {busy ? "Turning on..." : "Turn on"}
              </Button>
              {!banner && (
                <Button size="sm" variant="ghost" onClick={notNow}>
                  Not now
                </Button>
              )}
            </div>
          </>
        ) : (
          <>
            <p className="font-medium">
              Add Cadence to your Home Screen to get push
            </p>
            <p className="text-muted-foreground">{COPY[moment].body}</p>
            <ol className="list-decimal space-y-0.5 pl-5 text-muted-foreground">
              <li>
                Tap Share{" "}
                <Share className="inline size-3.5 align-text-top" aria-hidden />{" "}
                in Safari.
              </li>
              <li>Choose "Add to Home Screen".</li>
              <li>Open Cadence from your Home Screen.</li>
            </ol>
            {!banner && (
              <div className="pt-1">
                <Button size="sm" variant="ghost" onClick={notNow}>
                  Not now
                </Button>
              </div>
            )}
          </>
        )}
      </div>
      {banner && (
        <button
          type="button"
          onClick={notNow}
          aria-label="Dismiss"
          className="absolute right-2 top-2 rounded p-1 text-muted-foreground hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      )}
    </section>
  );
}

// ─── This browser's "Not now" history ───
// The cards share one history; the instructor banner keeps its own.

const HISTORY_KEY = "cadence-push-prompt";

function historyGroup(moment: PushPromptMoment) {
  return moment === "instructor-area" ? "instructor-banner" : "cards";
}

function readStored(): Record<string, unknown> {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(HISTORY_KEY) ?? "{}"
    );
    return typeof stored === "object" && stored !== null
      ? (stored as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function readHistory(moment: PushPromptMoment): PushPromptHistory {
  return readPushPromptHistory(readStored()[historyGroup(moment)]);
}

function writeHistory(moment: PushPromptMoment, history: PushPromptHistory) {
  try {
    localStorage.setItem(
      HISTORY_KEY,
      JSON.stringify({ ...readStored(), [historyGroup(moment)]: history })
    );
  } catch {
    // Storage blocked: the card may come back sooner, which is harmless.
  }
}
