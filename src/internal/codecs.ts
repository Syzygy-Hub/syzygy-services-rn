import type { StorageCodec } from 'syzygy-foundation-rn';

export const DEVICE_ID_IDENTIFIER = 'syzygy.device.uuid';

/**
 * Stores a string as is and also reads the JSON-quoted form, so values written
 * by 3.0.0 (raw or JSON encoded, depending on the storage used) stay readable.
 */
export const compatStringCodec: StorageCodec<string> = {
  encode: (value: string): string => value,
  decode: (raw: string): string => {
    if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed === 'string') return parsed;
      } catch {
        return raw;
      }
    }
    return raw;
  },
};
