/**
 * Minimal, strict URL parsing. React Native's built-in `URL` does not implement
 * `hostname` or `protocol`, so it cannot be used to decide where a token may go.
 */
export interface ParsedOrigin {
  /** Lower-case scheme without the colon. */
  readonly scheme: string;
  /** Lower-case host name, or the bracketed IPv6 literal. */
  readonly host: string;
}

/**
 * Returns the scheme and host of `url`, or `undefined` for anything ambiguous:
 * whitespace or control characters, backslashes, user info, percent-encoded or
 * non-ASCII host names. Callers treat `undefined` as "not allowed".
 */
export function parseOrigin(url: string): ParsedOrigin | undefined {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f\\]/.test(url)) return undefined;
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/i.exec(url);
  if (!match) return undefined;
  const authority = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(:[0-9]*)?$/i.exec(match[2]);
  if (!authority) return undefined;
  return { scheme: match[1].toLowerCase(), host: authority[1].toLowerCase() };
}
