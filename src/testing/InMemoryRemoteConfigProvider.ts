import { SystemTimeProvider } from 'syzygy-foundation-rn';
import type { TimeProvider } from 'syzygy-foundation-rn';

import type { RemoteConfigProvider } from '../remoteconfig/RemoteConfigProvider';

/** Seeded {@link RemoteConfigProvider} for tests. */
export class InMemoryRemoteConfigProvider implements RemoteConfigProvider {
  private store: Record<string, unknown>;
  private _lastFetchTime: number | undefined;

  private readonly timeProvider: TimeProvider;

  constructor(
    initialValues: Record<string, unknown> = {},
    timeProvider: TimeProvider = new SystemTimeProvider(),
  ) {
    this.timeProvider = timeProvider;
    this.store = { ...initialValues };
  }

  async fetch(): Promise<void> {
    this._lastFetchTime = this.timeProvider.now().millisecondsSinceEpoch;
  }

  setValue(key: string, value: unknown): void {
    this.store[key] = value;
  }

  getString(key: string, defaultValue?: string): string | undefined {
    const v = this.store[key];
    return typeof v === 'string' ? v : defaultValue;
  }

  getInt(key: string, defaultValue?: number): number | undefined {
    const v = this.store[key];
    return Number.isInteger(v) ? (v as number) : defaultValue;
  }

  getNumber(key: string, defaultValue?: number): number | undefined {
    const v = this.store[key];
    return typeof v === 'number' ? v : defaultValue;
  }

  getBoolean(key: string, defaultValue?: boolean): boolean | undefined {
    const v = this.store[key];
    return typeof v === 'boolean' ? v : defaultValue;
  }

  get lastFetchTime(): number | undefined {
    return this._lastFetchTime;
  }
}
