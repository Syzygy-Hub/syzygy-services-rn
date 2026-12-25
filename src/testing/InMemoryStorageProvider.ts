import {
  decodeStorageValue,
  encodeStorageValue,
  SyzygyErrorCode,
  SyzygyStorageError,
} from 'syzygy-foundation-rn';
import type { StorageKey, StorageProvider } from 'syzygy-foundation-rn';

/** Map-backed {@link StorageProvider} for tests. Nothing is persisted or protected. */
export class InMemoryStorageProvider implements StorageProvider {
  private readonly store = new Map<string, string>();

  async get<T>(key: StorageKey<T>): Promise<T | undefined> {
    const raw = this.store.get(key.identifier);
    if (raw === undefined) return key.defaultValue;
    const value = decodeStorageValue(key, raw);
    if (key.defaultValue !== undefined && typeof value !== typeof key.defaultValue) {
      throw new SyzygyStorageError(
        SyzygyErrorCode.decodingFailed,
        `StorageProvider: key "${key.identifier}" stores a value of type "${typeof value}" but type "${typeof key.defaultValue}" was requested`,
      );
    }
    return value;
  }

  async set<T>(value: T, key: StorageKey<T>): Promise<void> {
    this.store.set(key.identifier, encodeStorageValue(key, value));
  }

  async remove<T>(key: StorageKey<T>): Promise<void> {
    this.store.delete(key.identifier);
  }

  async clear(): Promise<void> {
    this.store.clear();
  }
}
