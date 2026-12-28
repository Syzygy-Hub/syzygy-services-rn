import type { ConnectivityState } from 'syzygy-foundation-rn';

import { BaseConnectivityProvider } from './BaseConnectivityProvider';

/**
 * A `ConnectivityProvider` fed by the app's own detector. It is `unknown` until
 * the first {@link report}.
 */
export class ReportedConnectivityProvider extends BaseConnectivityProvider {
  /** Listeners are told only when `state` differs from the current one. */
  report(state: ConnectivityState): void {
    this.update(state);
  }
}
