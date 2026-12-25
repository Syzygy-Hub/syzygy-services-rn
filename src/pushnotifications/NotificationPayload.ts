/** A push notification, whatever service delivered it. */
export interface NotificationPayload {
  readonly title?: string;
  readonly body?: string;
  /** Custom values; non-strings are their JSON text. */
  readonly data: Record<string, string>;
  /** First non-empty of `data.route`, `data.deeplink`, `data.url`. */
  readonly route?: string;
}

/** Builds a payload, deriving `route` from `data`. */
export function createNotificationPayload(
  title?: string,
  body?: string,
  data: Record<string, string> = {},
): NotificationPayload {
  const route = [data.route, data.deeplink, data.url].find((v) => !!v);
  return {
    ...(title !== undefined && { title }),
    ...(body !== undefined && { body }),
    data,
    ...(route !== undefined && { route }),
  };
}

export function createAlertNotification(title: string, message: string): NotificationPayload {
  return createNotificationPayload(title, message, { type: 'alert' });
}

export function createMessageNotification(
  senderName: string,
  preview: string,
  threadId: string,
): NotificationPayload {
  return createNotificationPayload(senderName, preview, { type: 'message', threadId });
}

export function createSilentNotification(data: Record<string, string>): NotificationPayload {
  return createNotificationPayload(undefined, undefined, { type: 'silent', ...data });
}

type Raw = Record<string, unknown>;

function isObject(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function stringMap(source: Raw, skip: string[]): Record<string, string> {
  const entries: [string, string][] = [];
  for (const [key, value] of Object.entries(source)) {
    if (skip.includes(key)) continue;
    try {
      const string = typeof value === 'string' ? value : JSON.stringify(value);
      if (typeof string === 'string') entries.push([key, string]);
    } catch {
      // Not representable as JSON (cycle or BigInt): left out.
    }
  }
  return Object.fromEntries(entries);
}

/**
 * Reads an APNs (`aps`), FCM (`notification` / `data`) or flat payload, given as
 * an object or JSON text. Malformed input gives an empty payload.
 */
export function parseNotificationPayload(raw: unknown): NotificationPayload {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return { data: {} };
    }
  }
  if (!isObject(value)) return { data: {} };

  const { aps, notification, data } = value;
  if (isObject(aps)) {
    const alert = aps.alert;
    return createNotificationPayload(
      isObject(alert) ? text(alert.title) : undefined,
      isObject(alert) ? text(alert.body) : text(alert),
      stringMap(value, ['aps']),
    );
  }
  if (isObject(notification) || isObject(data)) {
    return createNotificationPayload(
      isObject(notification) ? text(notification.title) : undefined,
      isObject(notification) ? text(notification.body) : undefined,
      isObject(data) ? stringMap(data, []) : {},
    );
  }
  return createNotificationPayload(
    text(value.title),
    text(value.body),
    stringMap(value, ['title', 'body']),
  );
}
