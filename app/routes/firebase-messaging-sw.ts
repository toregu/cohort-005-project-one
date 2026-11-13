import firebaseApp from "../../node_modules/firebase/firebase-app-compat.js?raw";
import firebaseMessaging from "../../node_modules/firebase/firebase-messaging-compat.js?raw";
import cadenceWorker from "~/push/firebase-messaging-sw.js?raw";
import { pushClientConfig } from "~/lib/push.server";

// FCM looks for its service worker at /firebase-messaging-sw.js. It is built
// here rather than kept in public/ because it needs the Firebase config from
// the environment. Firebase's compat bundles are inlined at build time, so no
// CDN is involved.
export function loader() {
  const config = pushClientConfig();
  if (!config) {
    return new Response("// Push is not configured.", {
      status: 404,
      headers: { "Content-Type": "text/javascript; charset=utf-8" },
    });
  }

  const body = [
    firebaseApp,
    firebaseMessaging,
    `self.CADENCE_FIREBASE_CONFIG = ${JSON.stringify(config.firebase)};`,
    cadenceWorker,
  ].join("\n");

  return new Response(body, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      // Browsers check for a new worker on navigation; never serve a stale one.
      "Cache-Control": "no-cache",
    },
  });
}
