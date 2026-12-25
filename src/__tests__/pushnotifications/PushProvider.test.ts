import { createStorageKey, stringStorageCodec } from 'syzygy-foundation-rn';

import {
  createAlertNotification,
  createMessageNotification,
  createNotificationPayload,
  createSilentNotification,
  parseNotificationPayload,
} from '../../pushnotifications/NotificationPayload';
import {
  DefaultPushProvider,
  PUSH_TOKEN_STORAGE_IDENTIFIER,
} from '../../pushnotifications/PushProvider';
import { InMemoryPushProvider } from '../../testing/InMemoryPushProvider';
import { InMemoryStorageProvider } from '../../testing/InMemoryStorageProvider';

describe('parseNotificationPayload', () => {
  it('reads APNs (push-apns)', () => {
    expect(
      parseNotificationPayload({ aps: { alert: { title: 'T', body: 'B' } }, route: '/a', n: 1 }),
    ).toEqual({ title: 'T', body: 'B', route: '/a', data: { route: '/a', n: '1' } });
  });

  it('reads an APNs string alert and JSON text input', () => {
    expect(parseNotificationPayload('{"aps":{"alert":"B"},"o":{"a":true},"z":null}')).toEqual({
      body: 'B',
      data: { o: '{"a":true}', z: 'null' },
    });
  });

  it('reads FCM (push-fcm)', () => {
    expect(
      parseNotificationPayload({
        notification: { title: 'T', body: 'B' },
        data: { deeplink: 'app://x' },
      }),
    ).toEqual({ title: 'T', body: 'B', route: 'app://x', data: { deeplink: 'app://x' } });
  });

  it('reads a flat map, with route precedence', () => {
    expect(
      parseNotificationPayload({ title: 'T', body: 'B', route: '', url: 'u', deeplink: 'd' }),
    ).toEqual({ title: 'T', body: 'B', route: 'd', data: { route: '', url: 'u', deeplink: 'd' } });
  });

  it.each([undefined, null, 1, 'nope', [], { aps: 5 }, { notification: 'x', data: 3 }, { b: 1n }])(
    'never throws for %p',
    (raw) => {
      expect(() => parseNotificationPayload(raw)).not.toThrow();
    },
  );

  it('has factory helpers', () => {
    expect(createNotificationPayload('a', 'b')).toEqual({ title: 'a', body: 'b', data: {} });
    expect(createAlertNotification('a', 'b').data).toEqual({ type: 'alert' });
    expect(createMessageNotification('a', 'b', '7').data).toEqual({
      type: 'message',
      threadId: '7',
    });
    expect(createSilentNotification({ url: 'u' })).toEqual({
      data: { type: 'silent', url: 'u' },
      route: 'u',
    });
  });
});

describe('DefaultPushProvider', () => {
  it('has no permission without an adapter', async () => {
    await expect(new DefaultPushProvider().requestPermission()).resolves.toBe(false);
  });

  it('registers the adapter token and forgets it on unregister', async () => {
    const deleteToken = jest.fn().mockResolvedValue(undefined);
    const provider = new DefaultPushProvider({
      requestPermission: async () => true,
      getToken: async () => 'tk',
      deleteToken,
    });
    const seen: (string | null)[] = [];
    const off = provider.onTokenChange((t) => seen.push(t));
    await expect(provider.requestPermission()).resolves.toBe(true);
    expect(provider.deviceToken).toBe('tk');
    provider.unregister();
    expect(provider.deviceToken).toBeNull();
    off();
    provider.registerToken('other');
    expect(seen).toEqual(['tk', null]);
    expect(deleteToken).toHaveBeenCalled();
  });

  it('turns an adapter error into false', async () => {
    const provider = new DefaultPushProvider({
      requestPermission: async () => Promise.reject(new Error('x')),
    });
    await expect(provider.requestPermission()).resolves.toBe(false);
  });

  it('delivers received notifications and taps until unsubscribed', () => {
    const provider = new DefaultPushProvider();
    const received = jest.fn();
    const tapped = jest.fn();
    const offReceived = provider.onNotification(received);
    provider.onNotificationTap(tapped);
    provider.handleNotification({ title: 'r' });
    provider.handleNotificationTap({ title: 't' });
    offReceived();
    provider.handleNotification({ title: 'r2' });
    expect(received).toHaveBeenCalledTimes(1);
    expect(tapped).toHaveBeenCalledWith({ title: 't', data: {} });
  });

  it('keeps the latest early tap for the first listener only (push-cold-tap)', () => {
    const provider = new DefaultPushProvider();
    provider.handleNotificationTap({ title: 'old' });
    provider.handleNotificationTap({ title: 'new' });
    const first = jest.fn();
    const second = jest.fn();
    provider.onNotificationTap(first);
    provider.onNotificationTap(second);
    expect(first.mock.calls).toEqual([[{ title: 'new', data: {} }]]);
    expect(second).not.toHaveBeenCalled();
  });

  it('InMemoryPushProvider grants permission and simulates', async () => {
    const provider = new InMemoryPushProvider();
    const received = jest.fn();
    provider.onNotification(received);
    await expect(provider.requestPermission()).resolves.toBe(true);
    provider.simulateNotification(createNotificationPayload('a', 'b', { k: 'v' }));
    expect(received).toHaveBeenCalledWith({ title: 'a', body: 'b', data: { k: 'v' } });
  });
});

describe('device token persistence', () => {
  const key = createStorageKey<string>(
    PUSH_TOKEN_STORAGE_IDENTIFIER,
    undefined,
    stringStorageCodec,
  );

  it('persists, restores and removes the token', async () => {
    const storage = new InMemoryStorageProvider();
    const first = new DefaultPushProvider(undefined, storage);
    first.registerToken('tk');
    await first.flush();
    await expect(storage.get(key)).resolves.toBe('tk');
    const second = new DefaultPushProvider(undefined, storage);
    await second.restore();
    expect(second.deviceToken).toBe('tk');
    second.unregister();
    await second.flush();
    await expect(storage.get(key)).resolves.toBeUndefined();
  });

  it.each(['registerToken', 'unregister'] as const)('%s before restore wins', async (action) => {
    const storage = new InMemoryStorageProvider();
    await storage.set('old', key);
    const provider = new DefaultPushProvider(undefined, storage);
    if (action === 'registerToken') provider.registerToken('new');
    else provider.unregister();
    await provider.restore();
    await provider.flush();
    expect(provider.deviceToken).toBe(action === 'registerToken' ? 'new' : null);
    await expect(storage.get(key)).resolves.toBe(action === 'registerToken' ? 'new' : undefined);
  });

  it('logs storage failures and keeps the token in memory', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fail = async (): Promise<never> => Promise.reject(new Error('locked'));
    const provider = new DefaultPushProvider(undefined, {
      get: fail,
      set: fail,
      remove: fail,
      clear: fail,
    });
    await provider.restore();
    provider.registerToken('tk');
    await provider.flush();
    expect(provider.deviceToken).toBe('tk');
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
