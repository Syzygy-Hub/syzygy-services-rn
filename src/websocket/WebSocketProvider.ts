import { SyzygyErrorCode, WebSocketError } from 'syzygy-foundation-rn';
import type {
  LoggerProtocol,
  MessageHandler,
  StateChangeHandler,
  WebSocketConnectionState,
  WebSocketMessage,
  WebSocketProvider,
} from 'syzygy-foundation-rn';

import { warn } from '../internal/log';
import { retryDelayMs } from '../networking/NetworkClient';

export { WebSocketError };
export type {
  MessageHandler,
  StateChangeHandler,
  WebSocketConnectionState,
  WebSocketMessage,
  WebSocketProvider,
};

/** The parts of a platform `WebSocket` the provider uses. */
export interface WebSocketLike {
  binaryType: string;
  onopen: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code?: number): void;
}

/** Creates a socket. `headers` is only passed when headers are configured. */
export type WebSocketFactory = (url: string, headers?: Record<string, string>) => WebSocketLike;

/** Options for {@link NativeWebSocketProvider}. */
export interface NativeWebSocketProviderOptions {
  /** Reconnection attempts after an unexpected drop. Default 3. */
  maxReconnectAttempts?: number;
  reconnectBaseDelayMs?: number;
  reconnectCapMs?: number;
  /** How long a handshake may take. Default 30000. */
  connectTimeoutMs?: number;
  /** Handshake headers, or a function called before every attempt. */
  headers?:
    Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  /**
   * Application-level ping, sent as a text message. JavaScript `WebSocket` has
   * no protocol ping, so nothing is sent unless this is set.
   */
  heartbeatMessage?: string;
  /** Interval for `heartbeatMessage`. Default 30000; `0` turns it off. */
  heartbeatIntervalMs?: number;
  /** Your own socket constructor. The default uses React Native's `WebSocket`. */
  webSocketFactory?: WebSocketFactory;
  logger?: LoggerProtocol;
}

type NativeConstructor = new (
  url: string,
  protocols?: string[],
  options?: { headers: Record<string, string> },
) => WebSocketLike;

const defaultFactory: WebSocketFactory = (url, headers) => {
  const Socket = (globalThis as unknown as { WebSocket: NativeConstructor }).WebSocket;
  // The third argument is a React Native extension for handshake headers.
  return headers ? new Socket(url, undefined, { headers }) : new Socket(url);
};

interface Pending {
  readonly url: string;
  readonly promise: Promise<void>;
  resolve(): void;
  reject(error: Error): void;
}

function createPending(url: string): Pending {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { url, promise, resolve, reject };
}

/** {@link WebSocketProvider} over the platform `WebSocket`. */
export class NativeWebSocketProvider implements WebSocketProvider {
  private socket: WebSocketLike | undefined;
  private _state: WebSocketConnectionState = 'disconnected';
  private readonly _messageHandlers = new Set<MessageHandler>();
  private readonly _stateHandlers = new Set<StateChangeHandler>();
  private readonly options: NativeWebSocketProviderOptions;
  private _url: string | undefined;
  private _pending: Pending | undefined;
  private _attempt = 0;
  /** Identifies the current attempt; anything from an older one is ignored. */
  private _generation = 0;
  private _reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private _connectTimer: ReturnType<typeof setTimeout> | undefined;
  private _heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private _disposed = false;

  constructor(options: NativeWebSocketProviderOptions = {}) {
    this.options = options;
  }

  get connectionState(): WebSocketConnectionState {
    return this._state;
  }

  /**
   * Resolves once the socket is open and rejects if the handshake fails. Calls
   * made while the same URL is connecting share one socket.
   */
  connect(url: string): Promise<void> {
    if (this._disposed) return Promise.reject(WebSocketError.disposed());
    if (this._url === url) {
      if (this._pending) return this._pending.promise;
      if (this._state === 'connected') return Promise.resolve();
    }
    this._teardown(new WebSocketError('Connection replaced', SyzygyErrorCode.cancelled));
    this._url = url;
    this._attempt = 0;
    const pending = createPending(url);
    this._pending = pending;
    void this._open(this._generation);
    return pending.promise;
  }

  async sendText(message: string): Promise<void> {
    this._connectedSocket().send(message);
  }

  async sendBinary(data: ArrayBuffer | Uint8Array): Promise<void> {
    this._connectedSocket().send(data);
  }

  onMessage(handler: MessageHandler): () => void {
    this._messageHandlers.add(handler);
    return (): void => {
      this._messageHandlers.delete(handler);
    };
  }

  onStateChange(handler: StateChangeHandler): () => void {
    this._stateHandlers.add(handler);
    return (): void => {
      this._stateHandlers.delete(handler);
    };
  }

  /** Closes and stops reconnecting. Handlers stay registered. */
  disconnect(): void {
    this._url = undefined;
    this._teardown(new WebSocketError('Disconnected', SyzygyErrorCode.cancelled));
    this._setState('disconnected');
  }

  dispose(): void {
    if (this._disposed) return;
    this.disconnect();
    this._disposed = true;
    this._messageHandlers.clear();
    this._stateHandlers.clear();
  }

  // ---------------------------------------------------------------------------

  private _connectedSocket(): WebSocketLike {
    if (this._disposed) throw WebSocketError.disposed();
    if (!this.socket || this._state !== 'connected') throw WebSocketError.notConnected();
    return this.socket;
  }

  /** Drops the current attempt or socket, its timers and any pending `connect()`. */
  private _teardown(reason: Error): void {
    this._generation++;
    clearTimeout(this._reconnectTimer);
    this._closeSocket();
    const pending = this._pending;
    this._pending = undefined;
    pending?.reject(reason);
  }

  private _closeSocket(): void {
    clearTimeout(this._connectTimer);
    clearInterval(this._heartbeatTimer);
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    socket.onopen = socket.onclose = socket.onmessage = null;
    // Some implementations throw if `error` fires with no handler.
    socket.onerror = (): void => undefined;
    try {
      socket.close();
    } catch {
      warn(this.options.logger, '[WebSocket] close() failed');
    }
  }

  private async _open(generation: number): Promise<void> {
    this._setState('connecting');
    if (generation !== this._generation || this._url === undefined) return;
    const timeout = this.options.connectTimeoutMs ?? 30000;
    this._connectTimer = setTimeout(
      () => this._failed(generation, 'WebSocket handshake timed out', SyzygyErrorCode.timeout),
      timeout,
    );
    try {
      const source = this.options.headers;
      const headers = typeof source === 'function' ? await source() : source;
      if (generation !== this._generation) return;
      const socket = (this.options.webSocketFactory ?? defaultFactory)(this._url, headers);
      this.socket = socket;
      socket.binaryType = 'arraybuffer';
      socket.onopen = (): void => this._opened(generation);
      socket.onerror = (): void => {
        // After a successful open, `close` handles the drop.
        if (this._state !== 'connected') this._failed(generation, 'WebSocket handshake failed');
      };
      socket.onclose = (): void => this._failed(generation, 'WebSocket closed');
      socket.onmessage = (event): void => this._received(generation, event.data);
    } catch (error) {
      this._failed(generation, 'WebSocket could not be opened', undefined, error as Error);
    }
  }

  private _opened(generation: number): void {
    if (generation !== this._generation) return;
    clearTimeout(this._connectTimer);
    this._attempt = 0;
    const pending = this._pending;
    this._pending = undefined;
    this._startHeartbeat();
    this._setState('connected');
    pending?.resolve();
  }

  /** The handshake failed, or an open connection dropped. */
  private _failed(
    generation: number,
    message: string,
    code: SyzygyErrorCode = SyzygyErrorCode.networkUnavailable,
    cause?: Error,
  ): void {
    if (generation !== this._generation) return;
    const next = ++this._generation;
    const wasOpen = this._state === 'connected';
    this._closeSocket();

    const pending = this._pending;
    if (pending) {
      // A failed connect() is reported to the caller and not retried.
      this._pending = undefined;
      this._url = undefined;
      this._setState('disconnected');
      pending.reject(new WebSocketError(message, code, cause));
      return;
    }

    if (wasOpen) this._attempt = 0;
    if (this._attempt >= (this.options.maxReconnectAttempts ?? 3)) {
      this._url = undefined;
      this._setState('disconnected');
      return;
    }
    const delay = retryDelayMs(
      this._attempt++,
      undefined,
      this.options.reconnectBaseDelayMs,
      this.options.reconnectCapMs,
    );
    this._reconnectTimer = setTimeout(() => void this._open(next), delay);
    this._setState('connecting');
  }

  private _received(generation: number, data: unknown): void {
    if (generation !== this._generation) return;
    let message: WebSocketMessage;
    if (typeof data === 'string') message = data;
    else if (data instanceof ArrayBuffer) message = new Uint8Array(data);
    else if (ArrayBuffer.isView(data)) {
      message = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } else return;
    this._messageHandlers.forEach((h) => h(message));
  }

  private _startHeartbeat(): void {
    const { heartbeatMessage, heartbeatIntervalMs = 30000 } = this.options;
    if (heartbeatMessage === undefined || heartbeatIntervalMs <= 0) return;
    this._heartbeatTimer = setInterval(() => {
      try {
        this.socket?.send(heartbeatMessage);
      } catch {
        warn(this.options.logger, '[WebSocket] heartbeat failed');
      }
    }, heartbeatIntervalMs);
  }

  private _setState(next: WebSocketConnectionState): void {
    if (this._state === next) return;
    this._state = next;
    this._stateHandlers.forEach((h) => h(next));
  }
}
