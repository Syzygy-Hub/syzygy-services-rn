import { isConnected } from 'syzygy-foundation-rn';
import type {
  ConnectivityProvider,
  ConnectivityState,
  ConnectivityStateListener,
} from 'syzygy-foundation-rn';

/** State and listeners shared by the detectors. Not exported from the package. */
export abstract class BaseConnectivityProvider implements ConnectivityProvider {
  private _state: ConnectivityState = 'unknown';
  private _disposed = false;
  private readonly _listeners = new Set<ConnectivityStateListener>();

  get state(): ConnectivityState {
    return this._state;
  }

  get isConnected(): boolean {
    return isConnected(this._state);
  }

  /**
   * Calls `listener` with the current state at once, then on every change.
   * After `dispose()` it is never called.
   */
  subscribe(listener: ConnectivityStateListener): () => void {
    if (this._disposed) return (): void => undefined;
    this._listeners.add(listener);
    listener(this._state);
    return (): void => {
      this._listeners.delete(listener);
    };
  }

  /** Removes all listeners. Safe to call twice. */
  dispose(): void {
    this._disposed = true;
    this._listeners.clear();
  }

  protected get disposed(): boolean {
    return this._disposed;
  }

  protected update(state: ConnectivityState): void {
    if (this._disposed || state === this._state) return;
    this._state = state;
    for (const listener of [...this._listeners]) {
      // A listener may unsubscribe others, or cause a newer state.
      if (this._state === state && this._listeners.has(listener)) listener(state);
    }
  }
}
