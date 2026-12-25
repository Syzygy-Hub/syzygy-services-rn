/**
 * The one redaction list and helpers used for logged headers and URLs, analytics
 * properties, crash metadata and breadcrumbs. Request and response bodies are
 * never logged.
 */

/** Replacement for a redacted value. */
export const REDACTED = '<redacted>';

/** Sensitive key names, lower case and without `-` or `_`. */
export const SENSITIVE_KEYS: readonly string[] = Object.freeze([
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'xapikey',
  'apikey',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'password',
  'secret',
  'clientsecret',
  'email',
  'userid',
  'uid',
  'traits',
  'sessionid',
]);

/** Matches a key against {@link SENSITIVE_KEYS}, ignoring case, `-` and `_`. */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.includes(key.toLowerCase().replace(/[-_]/g, ''));
}

/** Returns a copy of `headers` with sensitive values replaced. */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k, isSensitiveKey(k) ? REDACTED : v]),
  );
}

function decodeKey(key: string): string {
  try {
    return decodeURIComponent(key.replace(/\+/g, ' '));
  } catch {
    return key;
  }
}

/** Redacts user info and sensitive query or fragment parameters in a URL string. */
export function redactUrl(url: string): string {
  const withoutUserInfo = url.replace(
    /^([a-z][a-z0-9+.-]*:\/\/)[^/?#\\]*@/i,
    (_match, scheme: string) => `${scheme}${REDACTED}@`,
  );
  const start = withoutUserInfo.search(/[?#]/);
  if (start < 0) return withoutUserInfo;
  const tail = withoutUserInfo
    .slice(start)
    .replace(/([^?&#=;]+)=([^&#;]*)/g, (match: string, key: string) =>
      isSensitiveKey(decodeKey(key)) ? `${key}=${REDACTED}` : match,
    );
  return withoutUserInfo.slice(0, start) + tail;
}

function redact(value: unknown, seen: Set<object>): unknown {
  if (typeof value === 'string') {
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? redactUrl(value) : value;
  }
  if (typeof value !== 'object' || value === null || value instanceof Date) return value;
  if (seen.has(value)) return REDACTED;
  seen.add(value);
  const result = Array.isArray(value)
    ? value.map((item) => redact(item, seen))
    : Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, isSensitiveKey(k) ? REDACTED : redact(v, seen)]),
      );
  seen.delete(value);
  return result;
}

/** Returns a deep copy of `properties` with sensitive values replaced, including nested ones. */
export function redactProperties<T extends object>(properties: T): T {
  return redact(properties, new Set()) as T;
}
