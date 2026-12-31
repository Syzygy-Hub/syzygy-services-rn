import { BaseConnectivityProvider } from './BaseConnectivityProvider';

/** Resolves to `true` when online. Throwing or rejecting also means offline. */
export type ConnectivityCheck = () => boolean | Promise<boolean>;

const DEFAULT_INTERVAL_MS = 30_000;
const MIN_INTERVAL_MS = 1000;

/**
 * A `ConnectivityProvider` that runs `check` at once, and again `intervalMs`
 * (default 30 s, at least 1 s) after each check ends, never two at a time. It is
 * `unknown` until the first check finishes. Call `dispose()` to stop it.
 */
export class PollingConnectivityProvider extends BaseConnectivityProvider {
  private readonly check: ConnectivityCheck;
  private readonly intervalMs: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;

  constructor(check: ConnectivityCheck, intervalMs: number = DEFAULT_INTERVAL_MS) {
    super();
    this.check = check;
    this.intervalMs = Number.isFinite(intervalMs)
      ? Math.max(MIN_INTERVAL_MS, intervalMs)
      : DEFAULT_INTERVAL_MS;
    void this.refresh();
  }

  /**
   * Checks now, or waits for the check already running, and restarts the wait for
   * the next one. Never rejects.
   */
  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    clearTimeout(this.timer);
    this.running ??= new Promise<boolean>((resolve) => resolve(this.check()))
      .then(
        (online) => this.update(online ? 'connected' : 'disconnected'),
        () => this.update('disconnected'),
      )
      // A listener that throws must not stop the polling.
      .catch(() => undefined)
      .then(() => {
        this.running = undefined;
        if (!this.disposed) {
          this.timer = setTimeout(() => void this.refresh(), this.intervalMs);
        }
      });
    return this.running;
  }

  dispose(): void {
    clearTimeout(this.timer);
    super.dispose();
  }
}
