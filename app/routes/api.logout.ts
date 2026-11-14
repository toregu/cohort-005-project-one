import { redirect } from "react-router";
import type { Route } from "./+types/api.logout";
import { destroySession } from "~/lib/session";
import { releaseBrowserPush } from "~/lib/push.server";

export async function action({ request }: Route.ActionArgs) {
  // Stop the user's pushes reaching this browser once they've left it.
  await releaseBrowserPush(request);
  const cookie = await destroySession(request);

  return redirect("/", {
    headers: { "Set-Cookie": cookie },
  });
}
