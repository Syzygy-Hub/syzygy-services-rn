import { createNetworkRequest, SystemTimeProvider } from 'syzygy-foundation-rn';
import type { NetworkClientProtocol, TimeProvider } from 'syzygy-foundation-rn';

import { utf8Decode } from '../internal/encoding';
import { NetworkError } from '../networking/NetworkClient';

/**
 * Typed remote-configuration values. Getters return the supplied default when
 * the key is absent or has another type; strings are never converted.
 */
export interface RemoteConfigProvider {
  fetch(): Promise<void>;
  getString(key: string, defaultValue?: string): string | undefined;
  /** Whole numbers only. */
  getInt(key: string, defaultValue?: number): number | undefined;
  getNumber(key: string, defaultValue?: number): number | undefined;
  getBoolean(key: string, defaultValue?: boolean): boolean | undefined;
  /** Time (ms since epoch) of the last successful fetch. */
  readonly lastFetchTime: number | undefined;
}

/** Options for {@link NetworkRemoteConfigProvider}. */
export interface NetworkRemoteConfigProviderOptions {
  /** URL that returns a JSON object. */
  configUrl: string;
  network: NetworkClientProtocol;
  /** Used when a key is absent or `null` in the remote config. */
  defaults?: Record<string, unknown>;
  /** How long a fetched config stays fresh. Default 3600. */
  cacheTtlSeconds?: number;
  /** Clock for the cache age. Default: the system clock. */
  timeProvider?: TimeProvider;
}

const has = (object: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(object, key);

/** {@link RemoteConfigProvider} that reads a JSON object from a URL. */
export class NetworkRemoteConfigProvider implements RemoteConfigProvider {
  private readonly configUrl: string;
  private readonly network: NetworkClientProtocol;
  private readonly defaults: Record<string, unknown>;
  private readonly cacheTtlMs: number;
  private readonly timeProvider: TimeProvider;
  private cache: Record<string, unknown> = {};
  private _lastFetchTime: number | undefined;

  constructor(options: NetworkRemoteConfigProviderOptions) {
    this.configUrl = options.configUrl;
    this.network = options.network;
    this.defaults = options.defaults ?? {};
    this.cacheTtlMs = (options.cacheTtlSeconds ?? 3600) * 1000;
    this.timeProvider = options.timeProvider ?? new SystemTimeProvider();
  }

  /**
   * Fetches the config unless the cache is fresh. On failure, or when the body
   * is not a JSON object, it rejects and keeps the previous values.
   */
  async fetch(): Promise<void> {
    const age =
      this._lastFetchTime === undefined
        ? undefined
        : this.timeProvider.now().millisecondsSinceEpoch - this._lastFetchTime;
    if (age !== undefined && age < this.cacheTtlMs) return;
    const response = await this.network.execute(
      createNetworkRequest({
        url: this.configUrl,
        method: 'GET',
        headers: { Accept: 'application/json' },
      }),
    );
    if (!response.isSuccess) {
      throw NetworkError.http({
        statusCode: response.statusCode,
        headers: response.headers,
        body: response.data,
      });
    }
    const remote: unknown = JSON.parse(utf8Decode(response.data));
    if (typeof remote !== 'object' || remote === null || Array.isArray(remote)) {
      throw new TypeError('Remote config must be a JSON object');
    }
    this.cache = remote as Record<string, unknown>;
    this._lastFetchTime = this.timeProvider.now().millisecondsSinceEpoch;
  }

  getString(key: string, defaultValue?: string): string | undefined {
    const v = this._resolve(key);
    return typeof v === 'string' ? v : defaultValue;
  }

  getInt(key: string, defaultValue?: number): number | undefined {
    const v = this._resolve(key);
    return Number.isInteger(v) ? (v as number) : defaultValue;
  }

  getNumber(key: string, defaultValue?: number): number | undefined {
    const v = this._resolve(key);
    return typeof v === 'number' ? v : defaultValue;
  }

  getBoolean(key: string, defaultValue?: boolean): boolean | undefined {
    const v = this._resolve(key);
    return typeof v === 'boolean' ? v : defaultValue;
  }

  get lastFetchTime(): number | undefined {
    return this._lastFetchTime;
  }

  private _resolve(key: string): unknown {
    if (has(this.cache, key) && this.cache[key] !== null) return this.cache[key];
    return has(this.defaults, key) ? this.defaults[key] : undefined;
  }
}
