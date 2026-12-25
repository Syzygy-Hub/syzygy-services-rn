import type { StorageProvider } from 'syzygy-foundation-rn';

import type { NotificationPayload } from '../pushnotifications/NotificationPayload';
import { DefaultPushProvider } from '../pushnotifications/PushProvider';
import type { PushAdapter } from '../pushnotifications/PushProvider';

/** Push provider for tests: permission is granted unless an adapter says otherwise. */
export class InMemoryPushProvider extends DefaultPushProvider {
  constructor(
    adapter: PushAdapter = { requestPermission: async (): Promise<boolean> => true },
    storage?: StorageProvider,
  ) {
    super(adapter, storage);
  }

  /** Delivers `payload` to the received listeners. */
  simulateNotification(payload: NotificationPayload): void {
    this.handleNotification({ notification: payload, data: payload.data });
  }
}
