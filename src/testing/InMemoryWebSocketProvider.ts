import { WebSocketError } from 'syzygy-foundation-rn';
import type {
  MessageHandler,
  StateChangeHandler,
  WebSocketConnectionState,
  WebSocketMessage,
  WebSocketProvider,
} from 'syzygy-foundation-rn';

/** {@link WebSocketProvider} for tests: connects at once and records what is sent. */
export class InMemoryWebSocketProvider implements WebSocketProvider {
  readonly sentMessages: WebSocketMessage[] = [];
  private _state: WebSocketConnectionState = 'disconnected';
  private _disposed = false;
  private readonly _messageHandlers = new Set<MessageHandler>();
  private readonly _stateHandlers = new Set<StateChangeHandler>();

  get connectionState(): WebSocketConnectionState {
    return this._state;
  }

  async connect(_url: string): Promise<void> {
    if (this._disposed) throw WebSocketError.disposed();
    this._setState('connecting');
    this._setState('connected');
  }

  async sendText(message: string): Promise<void> {
    this._assertConnected();
    this.sentMessages.push(message);
  }

  async sendBinary(data: ArrayBuffer | Uint8Array): Promise<void> {
    this._assertConnected();
    this.sentMessages.push(new Uint8Array(data).slice());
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

  disconnect(): void {
    this._setState('disconnected');
  }

  dispose(): void {
    if (this._disposed) return;
    this.disconnect();
    this._disposed = true;
    this._messageHandlers.clear();
    this._stateHandlers.clear();
  }

  /** Delivers a message as if the server had sent it. */
  simulateMessage(message: WebSocketMessage): void {
    this._messageHandlers.forEach((h) => h(message));
  }

  /** Simulates the server closing the connection. */
  simulateDisconnect(): void {
    this._setState('disconnected');
  }

  private _assertConnected(): void {
    if (this._disposed) throw WebSocketError.disposed();
    if (this._state !== 'connected') throw WebSocketError.notConnected();
  }

  private _setState(next: WebSocketConnectionState): void {
    if (this._state === next) return;
    this._state = next;
    this._stateHandlers.forEach((h) => h(next));
  }
}
