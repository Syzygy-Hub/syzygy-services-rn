import { createStorageKey } from 'syzygy-foundation-rn';
import type { LoggerProtocol, StorageProvider } from 'syzygy-foundation-rn';

import { compatStringCodec } from '../internal/codecs';
import { warn } from '../internal/log';

import { parseNotificationPayload } from './NotificationPayload';
import type { NotificationPayload } from './NotificationPayload';

/** Storage identifier of the persisted device token (the same as on iOS). */
export const PUSH_TOKEN_STORAGE_IDENTIFIER = 'com.syzygy.push.deviceToken';

const TOKEN_KEY = createStorageKey<string>(
  PUSH_TOKEN_STORAGE_IDENTIFIER,
  undefined,
  compatStringCodec,
);

export type NotificationHandler = (payload: NotificationPayload) => void;
export type TokenListener = (token: string | null) => void;

/**
 * The app's link to its push service (APNs, FCM or any other): permission and
 * token.
 */
export interface PushAdapter {
  requestPermission(): Promise<boolean>;
  /** When provided, the token is registered after permission is granted. */
  getToken?(): Promise<string | null | undefined>;
  /** Called by `unregister()`. */
  deleteToken?(): Promise<void>;
}

/** Push permission, device token and notification routing. */
export interface PushProvider {
  requestPermission(): Promise<boolean>;
  registerToken(token: string): void;
  readonly deviceToken: string | null;
  /** Forgets the token. */
  unregister(): void;
  /** Each `on...` method returns an unsubscribe function. */
  onTokenChange(listener: TokenListener): () => void;
  /** Call for a notification that arrived. */
  handleNotification(raw: unknown): NotificationPayload;
  onNotification(listener: NotificationHandler): () => void;
  /** Call when the user taps a notification. */
  handleNotificationTap(raw: unknown): NotificationPayload;
  /** A tap made before any listener existed is delivered to the first one. */
  onNotificationTap(listener: NotificationHandler): () => void;
}

function subscribe<T>(set: Set<T>, listener: T): () => void {
  set.add(listener);
  return (): void => {
    set.delete(listener);
  };
}

/**
 * {@link PushProvider} driven by the app. Without an adapter, permission is
 * `false`. With `storage`, the device token is kept across launches.
 */
export class DefaultPushProvider implements PushProvider {
  private readonly adapter?: PushAdapter;
  private readonly storage?: StorageProvider;
  private readonly logger?: LoggerProtocol;
  private _token: string | null = null;
  /** Set once the app registers or unregisters; a restored token is then stale. */
  private _tokenChanged = false;
  private _writes: Promise<void> = Promise.resolve();
  private readonly _restored: Promise<void>;
  private _pendingTap: NotificationPayload | undefined;
  private readonly _tokenListeners = new Set<TokenListener>();
  private readonly _receivedListeners = new Set<NotificationHandler>();
  private readonly _tapListeners = new Set<NotificationHandler>();

  constructor(adapter?: PushAdapter, storage?: StorageProvider, logger?: LoggerProtocol) {
    this.adapter = adapter;
    this.storage = storage;
    this.logger = logger;
    this._restored = this._load();
  }

  /** Resolves once the stored token has been loaded. Never rejects. */
  restore(): Promise<void> {
    return this._restored;
  }

  /** Resolves once all pending storage writes have finished. */
  flush(): Promise<void> {
    return this._writes;
  }

  /** Never rejects. */
  async requestPermission(): Promise<boolean> {
    let granted = false;
    try {
      granted = (await this.adapter?.requestPermission()) === true;
      if (granted) {
        const token = await this.adapter?.getToken?.();
        if (token) this.registerToken(token);
      }
    } catch {
      // A failed token fetch leaves the granted permission as it is.
    }
    return granted;
  }

  registerToken(token: string): void {
    this._tokenChanged = true;
    this._write((storage) => storage.set(token, TOKEN_KEY));
    this._setToken(token);
  }

  get deviceToken(): string | null {
    return this._token;
  }

  unregister(): void {
    this._tokenChanged = true;
    this._write((storage) => storage.remove(TOKEN_KEY));
    this._setToken(null);
    this.adapter?.deleteToken?.().catch(() => undefined);
  }

  onTokenChange(listener: TokenListener): () => void {
    return subscribe(this._tokenListeners, listener);
  }

  handleNotification(raw: unknown): NotificationPayload {
    const payload = parseNotificationPayload(raw);
    this._receivedListeners.forEach((l) => l(payload));
    return payload;
  }

  onNotification(listener: NotificationHandler): () => void {
    return subscribe(this._receivedListeners, listener);
  }

  handleNotificationTap(raw: unknown): NotificationPayload {
    const payload = parseNotificationPayload(raw);
    if (this._tapListeners.size === 0) this._pendingTap = payload;
    else this._tapListeners.forEach((l) => l(payload));
    return payload;
  }

  onNotificationTap(listener: NotificationHandler): () => void {
    const unsubscribe = subscribe(this._tapListeners, listener);
    const pending = this._pendingTap;
    this._pendingTap = undefined;
    if (pending) listener(pending);
    return unsubscribe;
  }

  private async _load(): Promise<void> {
    try {
      const stored = await this.storage?.get(TOKEN_KEY);
      if (stored && !this._tokenChanged) this._setToken(stored);
    } catch {
      warn(this.logger, '[PushProvider] Could not read the stored token');
    }
  }

  private _write(work: (storage: StorageProvider) => Promise<void>): void {
    const storage = this.storage;
    if (!storage) return;
    this._writes = this._writes
      .then(() => work(storage))
      .catch(() => warn(this.logger, '[PushProvider] Could not update the stored token'));
  }

  private _setToken(token: string | null): void {
    if (this._token === token) return;
    this._token = token;
    this._tokenListeners.forEach((l) => l(token));
  }
}
