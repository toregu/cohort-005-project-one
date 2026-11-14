import { redirect } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/api.switch-user";
import { setCurrentUserId } from "~/lib/session";
import { parseFormData } from "~/lib/validation";
import { releaseBrowserPush } from "~/lib/push.server";

const switchUserSchema = z.object({
  userId: z.coerce.number().int().positive("Invalid user ID"),
});

export async function action({ request, url }: Route.ActionArgs) {
  const formData = await request.formData();
  const parsed = parseFormData(formData, switchUserSchema);

  if (!parsed.success) {
    throw new Response("Invalid user ID", { status: 400 });
  }

  // The previous user's pushes must stop reaching this browser.
  await releaseBrowserPush(request);
  const cookie = await setCurrentUserId(request, parsed.data.userId);

  return redirect(url.searchParams.get("redirectTo") ?? "/", {
    headers: { "Set-Cookie": cookie },
  });
}
