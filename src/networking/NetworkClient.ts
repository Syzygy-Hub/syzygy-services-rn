import {
  createNetworkResponse,
  SystemTimeProvider,
  SyzygyErrorCode,
  SyzygyErrorSeverity,
} from 'syzygy-foundation-rn';
import type {
  LoggerProtocol,
  NetworkClientProtocol,
  NetworkRequest,
  NetworkResponse,
  SyzygyError,
  TimeProvider,
} from 'syzygy-foundation-rn';

import { redactText, redactUrl } from '../redaction/Redaction';

// ---------------------------------------------------------------------------
// NetworkError
// ---------------------------------------------------------------------------

/** Details of the HTTP response behind a {@link NetworkError}. */
export interface NetworkErrorResponse {
  readonly statusCode: number;
  readonly headers: Record<string, string>;
  readonly body: Uint8Array;
}

/** A network or HTTP failure. For HTTP failures the message is `HTTP <status>`. */
export class NetworkError extends Error implements SyzygyError {
  readonly code: SyzygyErrorCode;
  readonly severity: SyzygyErrorSeverity;
  readonly underlyingError?: Error;
  /** HTTP status, when a response was received. */
  readonly statusCode?: number;
  /** Response headers (lower-case names), when a response was received. */
  readonly headers?: Record<string, string>;
  /** Response body, when a response was received. Never logged by the library. */
  readonly body?: Uint8Array;

  constructor(
    message: string,
    code: SyzygyErrorCode,
    severity: SyzygyErrorSeverity = SyzygyErrorSeverity.Error,
    underlyingError?: Error,
    response?: NetworkErrorResponse,
  ) {
    super(message);
    this.name = 'NetworkError';
    this.code = code;
    this.severity = severity;
    this.underlyingError = underlyingError;
    this.statusCode = response?.statusCode;
    this.headers = response?.headers;
    this.body = response?.body;
  }

  /** The error for a non-2xx response. */
  static http(response: NetworkErrorResponse): NetworkError {
    return new NetworkError(
      `HTTP ${response.statusCode}`,
      errorCodeForStatus(response.statusCode),
      SyzygyErrorSeverity.Error,
      undefined,
      response,
    );
  }

  /** The error for a cancelled request or a disposed client. */
  static cancelled(message = 'Request cancelled'): NetworkError {
    return new NetworkError(message, SyzygyErrorCode.cancelled);
  }
}

function errorCodeForStatus(status: number): SyzygyErrorCode {
  if (status === 401) return SyzygyErrorCode.unauthenticated;
  if (status === 403) return SyzygyErrorCode.forbidden;
  if (status === 404) return SyzygyErrorCode.notFound;
  if (status >= 300 && status <= 399) return new SyzygyErrorCode(`redirect_${status}`);
  if (status >= 400 && status <= 499) return new SyzygyErrorCode(`client_error_${status}`);
  if (status >= 500 && status <= 599) return new SyzygyErrorCode(`server_error_${status}`);
  return SyzygyErrorCode.unknown;
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/** Intercepts a {@link NetworkRequest} before it is executed. */
export interface RequestInterceptor {
  /** Return the (possibly modified) request that should be sent. */
  intercept(request: NetworkRequest): NetworkRequest | Promise<NetworkRequest>;
}

/** Sleeps for `ms` between retries. Inject a stub in tests. */
export type BackoffClock = (ms: number) => Promise<void>;

/** The parts of a `fetch` response the client uses. */
export interface FetchResponseLike {
  readonly status: number;
  readonly headers: { forEach(callback: (value: string, key: string) => void): void };
  arrayBuffer(): Promise<ArrayBuffer>;
  readonly redirected?: boolean;
  /** Final URL of the response. */
  readonly url?: string;
}

/** The request passed to a {@link FetchFunction}. */
export interface FetchRequestInit {
  method: string;
  headers: Record<string, string>;
  body?: ArrayBuffer;
  signal: AbortSignal;
  /** Set for token refresh and the connectivity check. React Native ignores it. */
  redirect?: 'manual';
}

/** A request that must not be redirected. */
export type NoRedirectRequest = NetworkRequest & { readonly redirect?: 'manual' };

/** A `fetch`-compatible function, for example one that pins certificates. */
export type FetchFunction = (url: string, init: FetchRequestInit) => Promise<FetchResponseLike>;

export const BACKOFF_BASE_MS = 500;
export const BACKOFF_MULTIPLIER = 2.0;
export const BACKOFF_CAP_MS = 8000;
export const MAX_RETRY_ATTEMPTS = 3;

const RETRYABLE_STATUSES = [408, 429, 500, 502, 503, 504];
const IDEMPOTENT_METHODS = ['GET', 'HEAD', 'PUT', 'DELETE'];

/** Configuration options for {@link FetchNetworkClient}. */
export interface FetchNetworkClientOptions {
  /** Retries after the first attempt; `0` means exactly one attempt. Default 3. */
  maxRetries?: number;
  retryBaseDelayMs?: number;
  /** Cap for back-off and for `Retry-After`. */
  retryCapMs?: number;
  /** Applied to every request before dispatch. */
  interceptors?: RequestInterceptor[];
  backoffClock?: BackoffClock;
  /** When set, requests, responses and errors are logged with URLs redacted. */
  logger?: LoggerProtocol;
  /** Your own HTTP client. Defaults to the global `fetch`. */
  fetch?: FetchFunction;
  /** Clock for the elapsed time in logs. Default: the system clock. */
  timeProvider?: TimeProvider;
}

/** Retry delay: a numeric `Retry-After`, else full jitter. `retry` starts at 0. */
export function retryDelayMs(
  retry: number,
  retryAfter: string | undefined,
  baseMs: number = BACKOFF_BASE_MS,
  capMs: number = BACKOFF_CAP_MS,
): number {
  if (retryAfter !== undefined && /^\s*\d+(\.\d+)?\s*$/.test(retryAfter)) {
    return Math.min(capMs, Number(retryAfter) * 1000);
  }
  return Math.random() * Math.min(capMs, baseMs * Math.pow(BACKOFF_MULTIPLIER, retry));
}

function canRetry(request: NetworkRequest): boolean {
  return (
    IDEMPOTENT_METHODS.includes(request.method) ||
    Object.keys(request.headers).some((k) => k.toLowerCase() === 'idempotency-key')
  );
}

// ---------------------------------------------------------------------------
// FetchNetworkClient
// ---------------------------------------------------------------------------

/**
 * `fetch`-based {@link NetworkClientProtocol}.
 *
 * - Every non-2xx response throws a {@link NetworkError}.
 * - GET, HEAD, PUT, DELETE and requests with an `Idempotency-Key` header are
 *   retried on transport errors, timeouts and 408, 429, 500, 502, 503, 504.
 * - `timeoutSeconds` covers each attempt, including reading the body.
 */
export class FetchNetworkClient implements NetworkClientProtocol {
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryCapMs: number;
  private readonly interceptors: RequestInterceptor[];
  private readonly backoffClock: BackoffClock;
  private readonly logger?: LoggerProtocol;
  private readonly fetchFunction?: FetchFunction;
  private readonly timeProvider: TimeProvider;
  private readonly _cancellers = new Set<() => void>();
  private _disposed = false;

  constructor(options: FetchNetworkClientOptions = {}) {
    this.maxRetries = Math.max(0, options.maxRetries ?? MAX_RETRY_ATTEMPTS);
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? BACKOFF_BASE_MS;
    this.retryCapMs = options.retryCapMs ?? BACKOFF_CAP_MS;
    this.interceptors = options.interceptors ?? [];
    this.backoffClock = options.backoffClock ?? defaultBackoffClock;
    this.logger = options.logger;
    this.fetchFunction = options.fetch;
    this.timeProvider = options.timeProvider ?? new SystemTimeProvider();
  }

  /** Cancels in-flight requests; later calls to `execute()` throw. Safe to call twice. */
  dispose(): void {
    this._disposed = true;
    this._cancellers.forEach((cancel) => cancel());
    this._cancellers.clear();
  }

  /** @throws {@link NetworkError} */
  async execute(request: NetworkRequest): Promise<NetworkResponse> {
    this._throwIfDisposed();
    let intercepted = request;
    for (const interceptor of this.interceptors) {
      intercepted = await interceptor.intercept(intercepted);
    }

    const url = redactUrl(encodeDelimiters(intercepted.url));
    this.logger?.debug(`[NetworkClient] --> ${intercepted.method} ${url}`, {
      method: intercepted.method,
      url,
      headerKeys: Object.keys(intercepted.headers)
        .filter((k) => k.toLowerCase() !== 'authorization')
        .join(','),
      bodySize: String(intercepted.body ? intercepted.body.byteLength : 0),
    });

    const startTime = this.timeProvider.now();
    const retries = canRetry(intercepted) ? this.maxRetries : 0;

    for (let attempt = 0; ; attempt++) {
      try {
        this._throwIfDisposed();
        const response = await this._executeOnce(intercepted);
        this.logger?.debug(`[NetworkClient] <-- ${response.statusCode}`, {
          statusCode: String(response.statusCode),
          elapsedMs: String(this.timeProvider.since(startTime).milliseconds),
          bodySize: String(response.data.byteLength),
        });
        return response;
      } catch (err) {
        const error = err as NetworkError;
        const transient =
          error.statusCode !== undefined
            ? RETRYABLE_STATUSES.includes(error.statusCode)
            : error.code.equals(SyzygyErrorCode.timeout) ||
              error.code.equals(SyzygyErrorCode.networkUnavailable);
        if (!transient || attempt >= retries) {
          // Without the response, so a logger cannot serialize headers or the body.
          this.logger?.error(
            `[NetworkClient] ERROR ${intercepted.method} ${url}`,
            new NetworkError(redactText(error.message), error.code, error.severity),
            { elapsedMs: String(this.timeProvider.since(startTime).milliseconds) },
          );
          throw error;
        }
        const delay = retryDelayMs(
          attempt,
          error.headers?.['retry-after'],
          this.retryBaseDelayMs,
          this.retryCapMs,
        );
        await this._cancellable(this.backoffClock(delay));
      }
    }
  }

  private _throwIfDisposed(): void {
    if (this._disposed) throw NetworkError.cancelled('NetworkClient has been disposed');
  }

  /** Rejects with a cancelled error if the client is disposed while `work` runs. */
  private _cancellable<T>(work: Promise<T>, onCancel?: () => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const cancel = (): void => {
        onCancel?.();
        reject(NetworkError.cancelled('NetworkClient has been disposed'));
      };
      this._cancellers.add(cancel);
      work.then(
        (value) => {
          this._cancellers.delete(cancel);
          resolve(value);
        },
        (error: unknown) => {
          this._cancellers.delete(cancel);
          reject(error);
        },
      );
      if (this._disposed) cancel();
    });
  }

  private async _executeOnce(request: NetworkRequest): Promise<NetworkResponse> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        // Reject first so the timeout wins over the abort error.
        reject(
          new NetworkError(
            `Request timed out after ${request.timeoutSeconds}s`,
            SyzygyErrorCode.timeout,
          ),
        );
        controller.abort();
      }, request.timeoutSeconds * 1000);
    });

    try {
      const exchange = Promise.race([this._exchange(request, controller.signal), timeout]);
      return await this._cancellable(exchange, () => controller.abort());
    } finally {
      clearTimeout(timer);
    }
  }

  private async _exchange(request: NetworkRequest, signal: AbortSignal): Promise<NetworkResponse> {
    let statusCode: number;
    let data: Uint8Array;
    const headers: Record<string, string> = {};
    const { redirect } = request as NoRedirectRequest;
    let followed = false;
    try {
      const send = this.fetchFunction ?? (fetch as unknown as FetchFunction);
      const raw = await send(request.url, {
        method: request.method,
        headers: request.headers,
        // A copy of exactly the body bytes, accepted by every `fetch`.
        body: request.body && (new Uint8Array(request.body).buffer as ArrayBuffer),
        signal,
        ...(redirect && { redirect }),
      });
      statusCode = raw.status;
      followed = redirect !== undefined && wasRedirected(raw, request.url);
      raw.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      data =
        request.method === 'HEAD' || statusCode === 204 || statusCode === 205
          ? new Uint8Array(0)
          : new Uint8Array(await raw.arrayBuffer());
    } catch (err) {
      const error = err as Error;
      if (error.name === 'AbortError') throw NetworkError.cancelled();
      throw new NetworkError(
        'Network request failed',
        SyzygyErrorCode.networkUnavailable,
        SyzygyErrorSeverity.Error,
        error,
      );
    }

    if (followed) {
      // Carries no status, so the target's answer is never taken as the endpoint's.
      throw new NetworkError('Request was redirected', new SyzygyErrorCode('redirected'));
    }
    if (statusCode === 0) {
      throw new NetworkError('Network request failed', SyzygyErrorCode.networkUnavailable);
    }
    if (statusCode < 200 || statusCode > 299) {
      throw NetworkError.http({ statusCode, headers, body: data });
    }
    return createNetworkResponse({ statusCode, data, headers });
  }
}

/** A URL to be logged is one URL, so nothing in it may end it early. */
function encodeDelimiters(url: string): string {
  return url.replace(/[\s"'<>]/g, (char) => (char === "'" ? '%27' : encodeURIComponent(char)));
}

/** React Native's `fetch` has no `redirected`, so the final URL is compared instead. */
function wasRedirected(response: FetchResponseLike, requested: string): boolean {
  if (response.redirected !== undefined) return response.redirected;
  return !!response.url && comparableUrl(response.url) !== comparableUrl(requested);
}

/** Removes differences a platform may introduce without any redirect. */
function comparableUrl(url: string): string {
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^#]*)/i.exec(url);
  if (!match) return url;
  const scheme = match[1].toLowerCase();
  const port = scheme === 'https' ? /:443$/ : /:80$/;
  const path = match[3].startsWith('/') ? match[3] : `/${match[3]}`;
  return `${scheme}://${match[2].toLowerCase().replace(port, '')}${safeDecode(path)}`;
}

function safeDecode(text: string): string {
  try {
    return decodeURI(text);
  } catch {
    return text;
  }
}

function defaultBackoffClock(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
