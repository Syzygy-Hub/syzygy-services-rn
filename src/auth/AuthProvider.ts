import {
  AuthState,
  createNetworkRequest,
  createStorageKey,
  createSyzygyTimestamp,
  SyzygyErrorCode,
  SystemTimeProvider,
} from 'syzygy-foundation-rn';
import type {
  AuthProvider,
  AuthStateListener,
  AuthToken,
  LoggerProtocol,
  NetworkClientProtocol,
  NetworkResponse,
  StorageKey,
  StorageProvider,
  TimeProvider,
} from 'syzygy-foundation-rn';

import { compatStringCodec } from '../internal/codecs';
import { utf8Decode, utf8Encode } from '../internal/encoding';
import { warn } from '../internal/log';
import { isExpiredAt } from '../internal/time';
import { AuthenticatedNetworkClient } from '../networking/AuthenticatedNetworkClient';
import { FetchNetworkClient } from '../networking/NetworkClient';
import type { NoRedirectRequest } from '../networking/NetworkClient';
import { SecureStorageProvider } from '../persistence/SecureStorageProvider';
import type { SecureStoreAdapter } from '../persistence/SecureStorageProvider';

import { AuthError } from './AuthError';
import type { BiometricAuthenticator } from './BiometricAuthenticator';
import { extractExpFromJwt } from './jwt';

// Same identifiers and shape as 3.0.0.
const ACCESS_TOKEN_KEY = createStorageKey<string>(
  'syzygy.auth.accessToken',
  undefined,
  compatStringCodec,
);
const REFRESH_TOKEN_KEY = createStorageKey<string>(
  'syzygy.auth.refreshToken',
  undefined,
  compatStringCodec,
);
const EXPIRES_AT_KEY = createStorageKey<number>('syzygy.auth.expiresAt');

/** How `JWTAuthProvider` refreshes tokens (OAuth 2.0 `refresh_token` grant). */
export interface TokenRefreshConfig {
  readonly endpoint: string;
  readonly clientId?: string;
  readonly extraParameters?: Record<string, string>;
  /** Request body encoding. Default `form`. */
  readonly encoding?: 'form' | 'json';
}

/** Options for {@link JWTAuthProvider}. */
export interface JWTAuthProviderOptions {
  /** Token storage. Default: a `SecureStorageProvider` over `secureStore`. */
  storage?: StorageProvider;
  /** Used to build the default storage; ignored when `storage` is set. */
  secureStore?: SecureStoreAdapter;
  /**
   * Storage used by an earlier version of your app. A session found there is
   * moved to `storage`, and removed from here once the move has been saved.
   */
  legacyStorage?: StorageProvider;
  /** Without it, `refresh()` throws. */
  refresh?: TokenRefreshConfig;
  /** A plain network client for refresh requests. Default: `FetchNetworkClient`. */
  network?: NetworkClientProtocol;
  /** Without it, biometrics are unavailable. */
  biometric?: BiometricAuthenticator;
  logger?: LoggerProtocol;
  /** Clock for token expiry. Default: the system clock. */
  timeProvider?: TimeProvider;
}

/**
 * JWT implementation of {@link AuthProvider}.
 *
 * State changes are synchronous; storage writes run in the order of the calls
 * and can be awaited with {@link flush}. The stored session is restored by the
 * constructor; `authenticate()` and `signOut()` made before that finishes win.
 */
export class JWTAuthProvider implements AuthProvider {
  private _state: AuthState = AuthState.unauthenticated();
  private _token: AuthToken | undefined;
  /** Bumped by `authenticate()` and `signOut()` to discard older results. */
  private _epoch = 0;
  private _restore: Promise<void> | undefined;
  private _refresh: Promise<AuthToken> | undefined;
  private _writes: Promise<unknown> = Promise.resolve();
  private readonly _listeners = new Set<AuthStateListener>();
  private readonly storage: StorageProvider;
  private readonly legacyStorage?: StorageProvider;
  private readonly refreshConfig?: TokenRefreshConfig;
  private readonly network: NetworkClientProtocol;
  private readonly biometric?: BiometricAuthenticator;
  private readonly logger?: LoggerProtocol;
  private readonly timeProvider: TimeProvider;

  constructor(options: JWTAuthProviderOptions = {}) {
    if (options.network instanceof AuthenticatedNetworkClient) {
      throw new TypeError('JWTAuthProvider needs a plain network client for refresh requests');
    }
    this.logger = options.logger;
    this.storage =
      options.storage ?? new SecureStorageProvider(options.secureStore, { logger: options.logger });
    this.legacyStorage = options.legacyStorage;
    this.refreshConfig = options.refresh;
    this.network = options.network ?? new FetchNetworkClient();
    this.biometric = options.biometric;
    this.timeProvider = options.timeProvider ?? new SystemTimeProvider();
    void this.restore();
  }

  get state(): AuthState {
    return this._state;
  }

  subscribe(listener: AuthStateListener): () => void {
    this._listeners.add(listener);
    return (): void => {
      this._listeners.delete(listener);
    };
  }

  /** Signs in with `token` and persists it. Wins over a restore or refresh in flight. */
  authenticate(token: AuthToken): void {
    this._epoch++;
    this._refresh = undefined;
    this._token = token;
    void this._persist(token);
    this._setState(AuthState.authenticated(token));
  }

  /** Signs out and deletes the stored token. A refresh in flight then fails. */
  signOut(): void {
    this._epoch++;
    this._refresh = undefined;
    this._token = undefined;
    void this._delete();
    this._setState(AuthState.unauthenticated());
  }

  /**
   * Resolves once the stored session has been loaded. Started by the
   * constructor and safe to call again. It never rejects; after a failed read
   * the next call tries again.
   */
  restore(): Promise<void> {
    this._restore ??= this._load().catch(() => {
      warn(this.logger, '[JWTAuthProvider] Could not read the stored session');
      this._restore = undefined;
    });
    return this._restore;
  }

  /** Resolves once all pending storage writes have finished. */
  async flush(): Promise<void> {
    await this._writes;
  }

  /**
   * Refreshes the access token. Concurrent calls share one request.
   *
   * HTTP 400 and 401 end the session. Other failures keep the stored token.
   *
   * It settles only after the new token has been written, or the rejected one
   * removed. A failed write is logged and the token is still returned.
   * @throws {@link AuthError}
   */
  refresh(): Promise<AuthToken> {
    if (this._refresh) return this._refresh;
    const refresh = this._performRefresh(this._epoch).finally(() => {
      if (this._refresh === refresh) this._refresh = undefined;
    });
    this._refresh = refresh;
    return refresh;
  }

  /** Like {@link refresh}, resolving to `false` instead of rejecting. */
  async refreshToken(): Promise<boolean> {
    try {
      await this.refresh();
      return true;
    } catch {
      return false;
    }
  }

  /** Whether the injected {@link BiometricAuthenticator} says it can prompt. */
  canUseBiometric(): boolean {
    try {
      return this.biometric?.isAvailable() === true;
    } catch {
      return false;
    }
  }

  /**
   * Never rejects: cancellation, failure and errors all resolve to `false`.
   *
   * This is a yes/no check inside the app. It does not encrypt or bind the
   * stored token: see {@link BiometricAuthenticator} for its limits.
   */
  async authenticateWithBiometric(reason: string): Promise<boolean> {
    if (!this.canUseBiometric()) return false;
    try {
      return (await this.biometric?.authenticate(reason)) === true;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------

  /** The token to use instead of a refresh result that arrived too late. */
  private async _superseded(): Promise<AuthToken> {
    // A token set by `authenticate()` may still be being written.
    await this.flush();
    if (!this._token) throw AuthError.cancelled();
    return this._token;
  }

  private async _performRefresh(epoch: number): Promise<AuthToken> {
    await this.restore();
    if (epoch !== this._epoch) return this._superseded();

    const current = this._token;
    const config = this.refreshConfig;
    if (!config || !current?.refreshToken) throw AuthError.refreshNotConfigured();

    this._setState(AuthState.refreshing());

    let response: NetworkResponse | undefined;
    let failure: (Error & { statusCode?: number; code?: SyzygyErrorCode }) | undefined;
    try {
      response = await this.network.execute(refreshRequest(config, current.refreshToken));
    } catch (error) {
      failure = error as Error;
    }
    if (epoch !== this._epoch) return this._superseded();

    const status = response?.statusCode ?? failure?.statusCode;
    if (status === 400 || status === 401) {
      this._token = undefined;
      const deleted = this._delete();
      this._setState(AuthState.unauthenticated());
      await deleted;
      // A sign-in made while the old token was being removed wins.
      if (epoch !== this._epoch && this._token) return this._superseded();
      throw AuthError.refreshFailed(`HTTP ${status}`, SyzygyErrorCode.unauthenticated, failure);
    }

    const token = response?.isSuccess
      ? parseTokenResponse(response, current, this.timeProvider)
      : undefined;
    if (!token) {
      this._setState(
        isExpiredAt(current, this.timeProvider)
          ? AuthState.expired(current)
          : AuthState.authenticated(current),
      );
      if (failure) {
        throw AuthError.refreshFailed(
          failure.message,
          failure.code ?? SyzygyErrorCode.unknown,
          failure,
        );
      }
      if (status !== undefined && !response?.isSuccess) {
        throw AuthError.refreshFailed(`HTTP ${status}`, SyzygyErrorCode.unknown);
      }
      throw AuthError.refreshFailed('Unreadable response', SyzygyErrorCode.decodingFailed);
    }

    this._token = token;
    const saved = this._persist(token);
    this._setState(AuthState.authenticated(token));
    await saved;
    return epoch === this._epoch ? token : this._superseded();
  }

  private async _load(): Promise<void> {
    let token = await readToken(this.storage);
    let fromLegacy = false;
    if (!token && this.legacyStorage && this._epoch === 0) {
      token = await readToken(this.legacyStorage);
      fromLegacy = token !== undefined;
    }
    if (!token || this._epoch !== 0) return;

    this._token = token;
    if (fromLegacy) void this._migrate(token);
    this._setState(
      isExpiredAt(token, this.timeProvider)
        ? AuthState.expired(token)
        : AuthState.authenticated(token),
    );
  }

  private async _migrate(token: AuthToken): Promise<void> {
    const saved = await this._persist(token);
    const durable = !(this.storage instanceof SecureStorageProvider) || this.storage.isPersistent;
    const legacy = this.legacyStorage;
    if (saved && durable && legacy && legacy !== this.storage) {
      await this._write(() => removeToken(legacy));
    }
  }

  private _persist(token: AuthToken): Promise<boolean> {
    return this._write(async () => {
      await this.storage.set(token.accessToken, ACCESS_TOKEN_KEY);
      await setOrRemove(this.storage, REFRESH_TOKEN_KEY, token.refreshToken);
      await setOrRemove(this.storage, EXPIRES_AT_KEY, token.expiresAt?.millisecondsSinceEpoch);
    });
  }

  private _delete(): Promise<boolean> {
    const legacy = this.legacyStorage;
    if (legacy && legacy !== this.storage) void this._write(() => removeToken(legacy));
    return this._write(() => removeToken(this.storage));
  }

  /** Queues a write. Resolves to `false`, after logging, when it fails. */
  private _write(work: () => Promise<void>): Promise<boolean> {
    const result = this._writes.then(work).then(
      () => true,
      () => {
        warn(this.logger, '[JWTAuthProvider] Could not update the stored session');
        return false;
      },
    );
    this._writes = result;
    return result;
  }

  private _setState(next: AuthState): void {
    this._state = next;
    this._listeners.forEach((l) => l(next));
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function setOrRemove<T>(
  storage: StorageProvider,
  key: StorageKey<T>,
  value: T | undefined,
): Promise<void> {
  if (value === undefined) await storage.remove(key);
  else await storage.set(value, key);
}

async function removeToken(storage: StorageProvider): Promise<void> {
  await storage.remove(ACCESS_TOKEN_KEY);
  await storage.remove(REFRESH_TOKEN_KEY);
  await storage.remove(EXPIRES_AT_KEY);
}

async function readToken(storage: StorageProvider): Promise<AuthToken | undefined> {
  const accessToken = await storage.get(ACCESS_TOKEN_KEY);
  if (!accessToken) return undefined;
  const refreshToken = await storage.get(REFRESH_TOKEN_KEY);
  let expiresAtMs: unknown;
  try {
    expiresAtMs = await storage.get(EXPIRES_AT_KEY);
  } catch {
    expiresAtMs = undefined;
  }
  const millis = typeof expiresAtMs === 'string' ? Number(expiresAtMs) : expiresAtMs;
  return {
    accessToken,
    refreshToken: refreshToken || undefined,
    expiresAt:
      typeof millis === 'number' && Number.isFinite(millis)
        ? createSyzygyTimestamp(millis)
        : extractExpFromJwt(accessToken),
  };
}

function refreshRequest(config: TokenRefreshConfig, refreshToken: string): NoRedirectRequest {
  const fields: Record<string, string> = {
    ...config.extraParameters,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  };
  if (config.clientId !== undefined) fields.client_id = config.clientId;
  const json = config.encoding === 'json';
  const body = json
    ? JSON.stringify(fields)
    : Object.entries(fields)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
  const request = createNetworkRequest({
    url: config.endpoint,
    method: 'POST',
    headers: {
      'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: utf8Encode(body),
  });
  return { ...request, redirect: 'manual' };
}

function parseTokenResponse(
  response: NetworkResponse,
  current: AuthToken,
  time: TimeProvider,
): AuthToken | undefined {
  let json: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(utf8Decode(response.data));
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    json = parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const { access_token: access, refresh_token: refresh, expires_in: expiresIn } = json;
  if (typeof access !== 'string' || access === '') return undefined;

  const seconds =
    typeof expiresIn === 'number' || (typeof expiresIn === 'string' && expiresIn.trim() !== '')
      ? Number(expiresIn)
      : NaN;
  return {
    accessToken: access,
    refreshToken: typeof refresh === 'string' && refresh !== '' ? refresh : current.refreshToken,
    expiresAt: Number.isFinite(seconds)
      ? createSyzygyTimestamp(time.now().millisecondsSinceEpoch + seconds * 1000)
      : extractExpFromJwt(access),
  };
}
