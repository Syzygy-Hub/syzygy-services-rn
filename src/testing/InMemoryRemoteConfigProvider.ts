import type { RemoteConfigProvider } from '../remoteconfig/RemoteConfigProvider';

/** Seeded {@link RemoteConfigProvider} for tests. */
export class InMemoryRemoteConfigProvider implements RemoteConfigProvider {
  private store: Record<string, unknown>;
  private _lastFetchTime: number | undefined;

  constructor(initialValues: Record<string, unknown> = {}) {
    this.store = { ...initialValues };
  }

  async fetch(): Promise<void> {
    this._lastFetchTime = Date.now();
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
