import type { AuthToken, TimeProvider } from 'syzygy-foundation-rn';

/** Foundation's `isExpired`, read from an injected clock. */
export function isExpiredAt(token: AuthToken, time: TimeProvider): boolean {
  if (!token.expiresAt) return false;
  return token.expiresAt.millisecondsSinceEpoch < time.now().millisecondsSinceEpoch;
}
