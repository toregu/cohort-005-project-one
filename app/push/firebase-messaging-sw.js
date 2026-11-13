/* global firebase, clients */
// Cadence's FCM service worker. app/routes/firebase-messaging-sw.ts serves it
// at /firebase-messaging-sw.js after Firebase's compat bundles and a line that
// sets self.CADENCE_FIREBASE_CONFIG.
//
// Tab in the background: Firebase shows the OS notification from the push's
// title and body. Tab visible: Firebase shows nothing and hands the message to
// the page, which shows a toast (app/components/push-listener.tsx).

const NAVIGATE = "cadence:push-navigate";

// Clicking a push opens its Notification's page. Knock sends the page as
// data.url. FCM's own link must be https, so Cadence handles the click
// itself. Registered before Firebase's handler, which it then stops.
self.addEventListener("notificationclick", (event) => {
  const message = event.notification.data && event.notification.data.FCM_MSG;
  const url = sameOriginPath(message && message.data && message.data.url);
  event.notification.close();
  event.stopImmediatePropagation();
  event.waitUntil(openInCadence(url));
});

async function openInCadence(url) {
  const tabs = await clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const tab = tabs[0];
  if (!tab) return clients.openWindow(url);
  // The page navigates with React Router, so the app keeps its state.
  await tab.focus();
  tab.postMessage({ type: NAVIGATE, url });
}

function sameOriginPath(url) {
  try {
    const parsed = new URL(url || "/", self.location.origin);
    if (parsed.origin !== self.location.origin) return "/";
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return "/";
  }
}

firebase.initializeApp(self.CADENCE_FIREBASE_CONFIG);
firebase.messaging();
