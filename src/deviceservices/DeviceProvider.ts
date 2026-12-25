import { createStorageKey, SyzygyID } from 'syzygy-foundation-rn';
import type { StorageProvider } from 'syzygy-foundation-rn';

import { compatStringCodec, DEVICE_ID_IDENTIFIER } from '../internal/codecs';

/** Device and app metadata. */
export interface DeviceProvider {
  /** Identifier of this installation, created on first access and stored. */
  readonly deviceId: Promise<string>;
  readonly platform: string;
  readonly osVersion: string;
  /** The app's version, as supplied by the app. */
  readonly appVersion: string;
  readonly isSimulator: boolean;
}

const DEVICE_ID_KEY = createStorageKey<string>(DEVICE_ID_IDENTIFIER, undefined, compatStringCodec);

/** Options for {@link DefaultDeviceProvider}. */
export interface DefaultDeviceProviderOptions {
  /** Where the device ID is kept. */
  storage: StorageProvider;
  /** Your app's version. Default `unknown`. */
  appVersion?: string;
  /** For example `String(Platform.Version)`. Default `unknown`. */
  osVersion?: string;
  /** Default `false`. */
  isSimulator?: boolean;
}

/** {@link DeviceProvider} fed by values the app supplies. */
export class DefaultDeviceProvider implements DeviceProvider {
  private readonly storage: StorageProvider;
  private readonly _appVersion: string;
  private readonly _osVersion: string;
  private readonly _isSimulator: boolean;
  private _pendingId: Promise<string> | undefined;

  constructor(options: DefaultDeviceProviderOptions) {
    this.storage = options.storage;
    this._appVersion = options.appVersion ?? 'unknown';
    this._osVersion = options.osVersion ?? 'unknown';
    this._isSimulator = options.isSimulator ?? false;
  }

  get deviceId(): Promise<string> {
    // Shared so that concurrent callers cannot create two IDs.
    this._pendingId ??= this._loadOrCreate().catch((error: unknown) => {
      this._pendingId = undefined;
      throw error;
    });
    return this._pendingId;
  }

  get platform(): string {
    return 'rn';
  }

  get osVersion(): string {
    return this._osVersion;
  }

  get appVersion(): string {
    return this._appVersion;
  }

  get isSimulator(): boolean {
    return this._isSimulator;
  }

  private async _loadOrCreate(): Promise<string> {
    const stored = await this.storage.get(DEVICE_ID_KEY);
    if (stored) return stored;
    const id = SyzygyID.generate().rawValue;
    await this.storage.set(id, DEVICE_ID_KEY);
    return id;
  }
}
