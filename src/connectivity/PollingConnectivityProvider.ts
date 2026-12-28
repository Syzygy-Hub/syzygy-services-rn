import { BaseConnectivityProvider } from './BaseConnectivityProvider';

/** Resolves to `true` when online. Throwing or rejecting also means offline. */
export type ConnectivityCheck = () => boolean | Promise<boolean>;

const DEFAULT_INTERVAL_MS = 30_000;
const MIN_INTERVAL_MS = 1000;

/**
 * A `ConnectivityProvider` that runs `check` at once and then every `intervalMs`
 * (default 30 s, at least 1 s), never two at a time. It is `unknown` until the
 * first check finishes. Call `dispose()` to stop it.
 */
export class PollingConnectivityProvider extends BaseConnectivityProvider {
  private readonly check: ConnectivityCheck;
  private readonly timer: ReturnType<typeof setInterval>;
  private running: Promise<void> | undefined;

  constructor(check: ConnectivityCheck, intervalMs: number = DEFAULT_INTERVAL_MS) {
    super();
    this.check = check;
    const interval = Number.isFinite(intervalMs)
      ? Math.max(MIN_INTERVAL_MS, intervalMs)
      : DEFAULT_INTERVAL_MS;
    this.timer = setInterval(() => void this.refresh(), interval);
    void this.refresh();
  }

  /** Checks now, or waits for the check already running. Never rejects. */
  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.running ??= new Promise<boolean>((resolve) => resolve(this.check()))
      .then(
        (online) => this.update(online ? 'connected' : 'disconnected'),
        () => this.update('disconnected'),
      )
      // A listener that throws must not stop the polling.
      .catch(() => undefined)
      .then(() => {
        this.running = undefined;
      });
    return this.running;
  }

  dispose(): void {
    clearInterval(this.timer);
    super.dispose();
  }
}
