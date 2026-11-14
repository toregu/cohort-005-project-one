// Every Notification type, as a runtime list, so forms and Knock's replies can
// be parsed against it. app/lib/notify.server.ts gives each one its shape and
// fails to compile when the two drift apart. Safe to import in the browser.

export const NOTIFICATION_TYPES = [
  "refund-approved",
  "refund-declined",
  "refund-request-opened",
  "comment-replied",
  "comment-posted",
  "enrollment-created",
  "seat-claimed",
  "purchase-receipt",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export function isNotificationType(value: string): value is NotificationType {
  return NOTIFICATION_TYPES.some((type) => type === value);
}
