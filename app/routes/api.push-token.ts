import { data } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/api.push-token";
import { getCurrentUserId, setPushToken } from "~/lib/session";
import { parseJsonBody } from "~/lib/validation";
import { pushTokenStore } from "~/lib/knock.server";

// The browser posts its FCM token here when "Push on this device" turns on or
// off. The server merges it into the user's Knock channel data, because the
// browser setting channel data itself would replace other devices' tokens.
// The session remembers the token so logout and switching users can remove
// it (`releaseBrowserPush`).
const pushTokenSchema = z.discriminatedUnion("intent", [
  z.object({
    intent: z.literal("register"),
    token: z.string().min(1),
    replaces: z.string().min(1).optional(),
  }),
  z.object({
    intent: z.literal("unregister"),
    token: z.string().min(1),
  }),
]);

export async function action({ request }: Route.ActionArgs) {
  const userId = await getCurrentUserId(request);
  if (!userId) throw data("You must be logged in.", { status: 401 });

  const tokens = pushTokenStore;
  if (!tokens) throw data("Push is not configured.", { status: 503 });

  const parsed = await parseJsonBody(request, pushTokenSchema);
  if (!parsed.success) throw data("Invalid push token.", { status: 400 });

  const body = parsed.data;
  if (body.intent === "register") {
    await tokens.register(userId, body.token, { replaces: body.replaces });
  } else {
    await tokens.unregister(userId, body.token);
  }
  const cookie = await setPushToken(
    request,
    body.intent === "register" ? body.token : null
  );
  return data({ ok: true }, { headers: { "Set-Cookie": cookie } });
}
