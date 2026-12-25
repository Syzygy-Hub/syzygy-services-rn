import { decodeStorageValue, encodeStorageValue } from 'syzygy-foundation-rn';
import type { LoggerProtocol, StorageKey, StorageProvider } from 'syzygy-foundation-rn';

import { DEVICE_ID_IDENTIFIER } from '../internal/codecs';
import { warn } from '../internal/log';

/**
 * Secure key-value store supplied by the app, for example a wrapper around the
 * Keychain and Android Keystore. Every method may reject.
 */
export interface SecureStoreAdapter {
  /** Resolves to `null` when there is no value. */
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  /** Deleting a missing key succeeds. */
  delete(key: string): Promise<void>;
}

/** Adapter entry listing the keys written, so `clear()` removes only those. */
export const SECURE_STORAGE_INDEX_KEY = 'syzygy.secure.index';

/** One write queue per adapter, so instances sharing it cannot corrupt the index. */
const queues = new WeakMap<SecureStoreAdapter, Promise<unknown>>();

function memoryAdapter(): SecureStoreAdapter {
  const values = new Map<string, string>();
  return {
    read: async (key: string): Promise<string | null> => values.get(key) ?? null,
    write: async (key: string, value: string): Promise<void> => {
      values.set(key, value);
    },
    delete: async (key: string): Promise<void> => {
      values.delete(key);
    },
  };
}

/**
 * {@link StorageProvider} over an app-supplied {@link SecureStoreAdapter}.
 * Without an adapter, values are kept in memory only and a warning is logged:
 * nothing is ever written unprotected.
 */
export class SecureStorageProvider implements StorageProvider {
  /** `false` when there is no adapter and values are lost on restart. */
  readonly isPersistent: boolean;
  private readonly adapter: SecureStoreAdapter;

  constructor(adapter?: SecureStoreAdapter, options: { logger?: LoggerProtocol } = {}) {
    this.isPersistent = adapter !== undefined;
    this.adapter = adapter ?? memoryAdapter();
    if (!adapter) {
      warn(
        options.logger,
        '[SecureStorageProvider] No SecureStoreAdapter: values are kept in memory only.',
      );
    }
  }

  async get<T>(key: StorageKey<T>): Promise<T | undefined> {
    const raw = await this._enqueue(() => this.adapter.read(key.identifier));
    return raw === null || raw === undefined ? key.defaultValue : decodeStorageValue(key, raw);
  }

  async set<T>(value: T, key: StorageKey<T>): Promise<void> {
    const raw = encodeStorageValue(key, value);
    await this._enqueue(async () => {
      const index = await this._readIndex();
      if (!index.includes(key.identifier)) await this._writeIndex([...index, key.identifier]);
      await this.adapter.write(key.identifier, raw);
    });
  }

  async remove<T>(key: StorageKey<T>): Promise<void> {
    await this._enqueue(async () => {
      await this.adapter.delete(key.identifier);
      const index = await this._readIndex();
      if (index.includes(key.identifier)) {
        await this._writeIndex(index.filter((k) => k !== key.identifier));
      }
    });
  }

  /** Removes only the keys written through this class, keeping the device ID. */
  async clear(): Promise<void> {
    await this._enqueue(async () => {
      const index = await this._readIndex();
      for (const key of index) {
        if (key !== DEVICE_ID_IDENTIFIER) await this.adapter.delete(key);
      }
      if (index.includes(DEVICE_ID_IDENTIFIER)) await this._writeIndex([DEVICE_ID_IDENTIFIER]);
      else await this.adapter.delete(SECURE_STORAGE_INDEX_KEY);
    });
  }

  private _enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = (queues.get(this.adapter) ?? Promise.resolve()).then(work);
    queues.set(
      this.adapter,
      result.catch(() => undefined),
    );
    return result;
  }

  private async _readIndex(): Promise<string[]> {
    const raw = await this.adapter.read(SECURE_STORAGE_INDEX_KEY);
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : [];
    } catch {
      return [];
    }
  }

  private async _writeIndex(index: string[]): Promise<void> {
    await this.adapter.write(SECURE_STORAGE_INDEX_KEY, JSON.stringify(index));
  }
}
