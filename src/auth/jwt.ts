import { createSyzygyTimestamp } from 'syzygy-foundation-rn';
import type { SyzygyTimestamp } from 'syzygy-foundation-rn';

import { base64Decode, utf8Decode } from '../internal/encoding';

/**
 * Reads the `exp` claim of a JWT without verifying the signature. The payload is
 * base64url, padded or not. Returns `undefined` when it cannot be decoded.
 */
export function extractExpFromJwt(jwt: string): SyzygyTimestamp | undefined {
  try {
    const parts = jwt.split('.');
    if (parts.length < 2) return undefined;
    const bytes = base64Decode(parts[1]);
    if (!bytes) return undefined;
    const parsed = JSON.parse(utf8Decode(bytes)) as { exp?: unknown };
    if (typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp)) return undefined;
    return createSyzygyTimestamp(parsed.exp * 1000);
  } catch {
    return undefined;
  }
}
