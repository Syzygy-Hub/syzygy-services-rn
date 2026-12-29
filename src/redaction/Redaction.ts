/**
 * The one redaction list and helpers used for logged headers and URLs, analytics
 * properties, crash reports, breadcrumbs and error messages. Request and
 * response bodies are never logged.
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
  'passwd',
  'pwd',
  'passcode',
  'pin',
  'otp',
  'apisecret',
  'apitoken',
  'authtoken',
  'sessiontoken',
  'bearertoken',
  'privatetoken',
  'privatekey',
  'secretkey',
  'secretaccesskey',
  'accesskey',
  'csrftoken',
  'xcsrftoken',
  'xauthtoken',
  'devicetoken',
  'pushtoken',
  'fcmtoken',
  'codeverifier',
  'clientassertion',
  'assertion',
  'xgoogapikey',
  'subscriptionkey',
  'ocpapimsubscriptionkey',
  'signature',
  'xamzsignature',
  'xamzsecuritytoken',
  'xamzcredential',
  'cardnumber',
  'creditcard',
  'cvv',
  'cvc',
  'ssn',
]);

/** Redacted in URL query and fragment parameters only. */
const URL_ONLY_KEYS: readonly string[] = ['key', 'sig'];

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[-_]/g, '');

/** Matches a key against {@link SENSITIVE_KEYS}, ignoring case, `-` and `_`. */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.includes(normalizeKey(key));
}

/**
 * Returns a copy of `headers` with sensitive values replaced, and URLs inside
 * the other values redacted.
 */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k, isSensitiveKey(k) ? REDACTED : redactText(v)]),
  );
}

function decodeKey(key: string): string {
  try {
    return decodeURIComponent(key);
  } catch {
    return key;
  }
}

function isSensitiveParameter(name: string): boolean {
  const decoded = decodeKey(name);
  return isSensitiveKey(decoded) || URL_ONLY_KEYS.includes(normalizeKey(decoded));
}

/**
 * Redacts one `&`-separated part of a query. A name may also start after `?` or
 * `;`, and a hidden value runs to the end of the part.
 */
function redactSegment(segment: string): string {
  // Names and separators alternate, so each character is looked at once.
  const pieces = segment.split(/([?;])/);
  for (let i = 0; i < pieces.length; i += 2) {
    const equals = pieces[i].indexOf('=');
    if (equals > 0 && isSensitiveParameter(pieces[i].slice(0, equals))) {
      return `${pieces.slice(0, i).join('')}${pieces[i].slice(0, equals)}=${REDACTED}`;
    }
  }
  return segment;
}

/** Hides a non-empty fragment whole, and sensitive query values. */
function redactQueryAndFragment(url: string): string {
  const hash = url.indexOf('#');
  const beforeHash = hash < 0 ? url : url.slice(0, hash);
  let fragment = '';
  if (hash >= 0) fragment = hash === url.length - 1 ? '#' : `#${REDACTED}`;
  const question = beforeHash.indexOf('?');
  if (question < 0) return beforeHash + fragment;
  const query = beforeHash
    .slice(question + 1)
    .split('&')
    .map(redactSegment)
    .join('&');
  return `${beforeHash.slice(0, question + 1)}${query}${fragment}`;
}

/** Redacts one `scheme://...` URL; `start` is the index just after `://`. */
function redactAbsoluteUrl(url: string, start: number): string {
  const authority = url.slice(start).split(/[/?#]/, 1)[0];
  const at = authority.lastIndexOf('@');
  const safe = at < 0 ? url : `${url.slice(0, start)}${REDACTED}${url.slice(start + at)}`;
  return redactQueryAndFragment(safe);
}

const isLetter = (char: string): boolean => /[a-z]/i.test(char);
const isSchemeChar = (char: string): boolean => /[a-z0-9+.-]/i.test(char);

/** The end of the URL going on at `from`: white space, a quote or an angle bracket. */
function urlEnd(text: string, from: number): number {
  const delimiter = /[\s"'<>]/g;
  delimiter.lastIndex = from;
  for (let match = delimiter.exec(text); match; match = delimiter.exec(text)) {
    // Our own marker is part of the URL, so redacting twice changes nothing.
    if (!text.startsWith(REDACTED, match.index)) return match.index;
    delimiter.lastIndex = match.index + REDACTED.length;
  }
  return text.length;
}

/** The next URL at or after `from`. Linear: found from `://`, not by a regex. */
function findUrl(text: string, from: number): { start: number; end: number } | undefined {
  let separator = text.indexOf('://', from);
  while (separator >= 0) {
    let start = separator;
    while (start > from && isSchemeChar(text[start - 1])) start--;
    while (start < separator && !isLetter(text[start])) start++;
    if (start < separator) return { start, end: urlEnd(text, separator + 3) };
    separator = text.indexOf('://', separator + 3);
  }
  return undefined;
}

/** Redacts every URL inside `text` and leaves the rest as it is. */
function redactUrlsInside(text: string): string {
  let result = '';
  let done = 0;
  for (let url = findUrl(text, 0); url; url = findUrl(text, done)) {
    const value = text.slice(url.start, url.end);
    result += text.slice(done, url.start) + redactAbsoluteUrl(value, value.indexOf('://') + 3);
    done = url.end;
  }
  return result + text.slice(done);
}

/** Whether a scheme ends at `separator`, the index of a `://`. */
function hasScheme(text: string, separator: number): boolean {
  for (let i = separator - 1; i >= 0 && isSchemeChar(text[i]); i--) {
    if (isLetter(text[i])) return true;
  }
  return false;
}

/** Hides the user info after every `scheme://` in `url`, white space and quotes included. */
function redactUserInfo(url: string): string {
  const authorityEnd = /[/?#]/g;
  let result = '';
  let done = 0;
  for (let at = url.indexOf('://'); at >= 0; at = url.indexOf('://', at + 3)) {
    if (!hasScheme(url, at)) continue;
    const start = at + 3;
    authorityEnd.lastIndex = start;
    const end = authorityEnd.exec(url)?.index ?? url.length;
    const userEnd = url.slice(start, end).lastIndexOf('@');
    if (userEnd < 0) continue;
    result += url.slice(done, start) + REDACTED;
    done = start + userEnd;
  }
  return result + url.slice(done);
}

/**
 * Redacts user info, the fragment and sensitive query parameters in one URL. In
 * the query `key` and `sig` are sensitive too. The whole string is the URL: a
 * space or a quote does not end it, so a value holding one is hidden whole. Do
 * not pass a sentence: what follows a hidden value up to the next `&` is hidden
 * with it.
 */
export function redactUrl(url: string): string {
  return redactQueryAndFragment(redactUserInfo(url));
}

/** White space, if any, then a scheme and `://`. */
const STARTS_WITH_URL = /^\s*[a-z][a-z0-9+.-]*:\/\//i;

/** A line's `<type name>: `, also after `Caused by: `, when a URL follows it. */
const ERROR_HEADER =
  /^[ \t]*(?:Caused by: )?[\w$.]*(?:Error|Exception):(?=\s*[a-zA-Z][a-zA-Z0-9+.-]*:\/\/)/gm;

/** Redacts each error message that starts with a URL as one URL, up to the stack frames. */
function redactErrorMessages(text: string): string {
  const header = new RegExp(ERROR_HEADER);
  const messageEnd = /\n[ \t]*(?:at |Caused by: )/g;
  let result = '';
  let done = 0;
  while (header.exec(text)) {
    const start = header.lastIndex;
    messageEnd.lastIndex = start;
    const end = messageEnd.exec(text)?.index ?? text.length;
    result += text.slice(done, start) + redactUrl(text.slice(start, end));
    done = end;
    header.lastIndex = end;
  }
  return result + text.slice(done);
}

/**
 * Redacts one logged string; not exported from the package. A string that starts
 * with a URL is first redacted as one URL, so a value holding a space is hidden
 * whole. So is the message in `<type name>: <message>`. Then every URL inside the
 * text is redacted.
 */
export function redactText(text: string): string {
  const safe = STARTS_WITH_URL.test(text) ? redactUrl(text) : text;
  return redactUrlsInside(redactErrorMessages(safe));
}

/**
 * Redacts the stack of an error with this `message`; not exported from the
 * package. Knowing the message, it works for any type name.
 */
export function redactStack(stack: string, message: string): string {
  const start = STARTS_WITH_URL.test(message) ? stack.indexOf(`: ${message}`) + 2 : 0;
  const rest = stack.slice(start + message.length);
  const isHeader = start > 2 && !stack.slice(0, start).includes('\n') && /^(\n|$)/.test(rest);
  if (!isHeader) return redactText(stack);
  return stack.slice(0, start) + redactText(message) + redactText(rest);
}

function redact(value: unknown, seen: Set<object>): unknown {
  if (typeof value === 'string') return redactText(value);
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

/**
 * Returns a deep copy of `properties` with sensitive values replaced, including
 * nested ones, and URLs inside other strings redacted.
 */
export function redactProperties<T extends object>(properties: T): T {
  return redact(properties, new Set()) as T;
}
