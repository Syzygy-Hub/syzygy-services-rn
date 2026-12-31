import { AuthState, SystemTimeProvider } from 'syzygy-foundation-rn';
import type {
  AuthProvider,
  AuthToken,
  NetworkClientProtocol,
  NetworkRequest,
  NetworkResponse,
  TimeProvider,
} from 'syzygy-foundation-rn';

import { isExpiredAt } from '../internal/time';
import { parseOrigin } from '../internal/url';

import { NetworkError } from './NetworkClient';

/**
 * Whether a token may be sent to `url`: https only, and the host is listed
 * exactly or matches `*.example.com` (subdomains only).
 */
export function isHostAllowed(url: string, allowedHosts: readonly string[]): boolean {
  const origin = parseOrigin(url);
  if (!origin || origin.scheme !== 'https') return false;
  return allowedHosts.some((entry) => {
    const allowed = entry.toLowerCase();
    if (!allowed.startsWith('*.')) return origin.host === allowed;
    const suffix = allowed.slice(1);
    return suffix.length > 1 && origin.host.length > suffix.length && origin.host.endsWith(suffix);
  });
}

type Outcome = { response: NetworkResponse } | { error: unknown };

/**
 * Adds `Authorization: Bearer <token>` to requests for allowed hosts, and on a
 * 401 refreshes once and resends once.
 *
 * Redirects are followed by the underlying `fetch`. See the README for what
 * that means for the header on each platform.
 */
export class AuthenticatedNetworkClient implements NetworkClientProtocol {
  private readonly base: NetworkClientProtocol;
  private readonly auth: AuthProvider;
  private readonly allowedHosts: readonly string[];
  private readonly _cancellers = new Set<() => void>();
  private _disposed = false;
  private readonly timeProvider: TimeProvider;

  /** `timeProvider` is the clock for token expiry. Default: the system clock. */
  constructor(
    base: NetworkClientProtocol,
    auth: AuthProvider,
    allowedHosts: readonly string[],
    timeProvider: TimeProvider = new SystemTimeProvider(),
  ) {
    this.timeProvider = timeProvider;
    this.base = base;
    this.auth = auth;
    this.allowedHosts = [...allowedHosts];
  }

  execute(request: NetworkRequest): Promise<NetworkResponse> {
    if (this._disposed) {
      return Promise.reject(NetworkError.cancelled('NetworkClient has been disposed'));
    }
    return new Promise<NetworkResponse>((resolve, reject) => {
      const cancel = (): void => {
        reject(NetworkError.cancelled('NetworkClient has been disposed'));
      };
      this._cancellers.add(cancel);
      this._execute(request).then(
        (response) => {
          this._cancellers.delete(cancel);
          resolve(response);
        },
        (error: unknown) => {
          this._cancellers.delete(cancel);
          reject(error);
        },
      );
    });
  }

  /** Cancels callers waiting on this client. The wrapped client is left open. */
  dispose(): void {
    this._disposed = true;
    this._cancellers.forEach((cancel) => cancel());
    this._cancellers.clear();
  }

  private async _execute(request: NetworkRequest): Promise<NetworkResponse> {
    const callerAuthorized = Object.keys(request.headers).some(
      (k) => k.toLowerCase() === 'authorization',
    );
    if (callerAuthorized || !isHostAllowed(request.url, this.allowedHosts)) {
      return this.base.execute(request);
    }

    await (this.auth as { restore?: () => Promise<void> }).restore?.();

    let token = AuthState.token(this.auth.state);
    let refreshed = false;
    if (this.auth.state.kind === 'refreshing' || (token && isExpiredAt(token, this.timeProvider))) {
      refreshed = true;
      token = (await this._tryRefresh()) ?? AuthState.token(this.auth.state);
    }
    if (!token) return this.base.execute(request);

    const first = await this._send(request, token);
    if (!isUnauthorized(first)) return unwrap(first);

    let next: AuthToken | undefined = AuthState.token(this.auth.state);
    if (!next || next.accessToken === token.accessToken) {
      const mayRefresh =
        !refreshed && (next !== undefined || this.auth.state.kind === 'refreshing');
      next = mayRefresh ? await this._tryRefresh() : undefined;
    }
    if (!next || this._disposed) return unwrapUnauthorized(first);

    const second = await this._send(request, next);
    return isUnauthorized(second) ? unwrapUnauthorized(second) : unwrap(second);
  }

  private async _tryRefresh(): Promise<AuthToken | undefined> {
    try {
      return await this.auth.refresh();
    } catch {
      return undefined;
    }
  }

  private async _send(request: NetworkRequest, token: AuthToken): Promise<Outcome> {
    if (this._disposed) return { error: NetworkError.cancelled() };
    try {
      return {
        response: await this.base.execute({
          ...request,
          headers: { ...request.headers, Authorization: `Bearer ${token.accessToken}` },
        }),
      };
    } catch (error) {
      return { error };
    }
  }
}

function isUnauthorized(outcome: Outcome): boolean {
  if ('response' in outcome) return outcome.response.statusCode === 401;
  return (outcome.error as { statusCode?: number } | undefined)?.statusCode === 401;
}

function unwrap(outcome: Outcome): NetworkResponse {
  if ('response' in outcome) return outcome.response;
  throw outcome.error;
}

/** A 401 is always thrown, even if the wrapped client returned it as a response. */
function unwrapUnauthorized(outcome: Outcome): never {
  if ('error' in outcome) throw outcome.error;
  const { statusCode, headers, data } = outcome.response;
  throw NetworkError.http({ statusCode, headers, body: data });
}
