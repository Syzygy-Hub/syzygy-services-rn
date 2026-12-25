import { createStorageKey } from 'syzygy-foundation-rn';

import { SecureStorageProvider } from '../../persistence/SecureStorageProvider';
import type { SecureStoreAdapter } from '../../persistence/SecureStorageProvider';

function fake(): { adapter: SecureStoreAdapter; values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    adapter: {
      read: async (k) => values.get(k) ?? null,
      write: async (k, v) => void values.set(k, v),
      delete: async (k) => void values.delete(k),
    },
  };
}

const a = createStorageKey<number>('a', 7);
const b = createStorageKey<string>('b');

it('stores encoded values and applies defaults', async () => {
  const { adapter, values } = fake();
  const storage = new SecureStorageProvider(adapter);
  await expect(storage.get(a)).resolves.toBe(7);
  await storage.set(1, a);
  expect(values.get('a')).toBe('1');
  await expect(storage.get(a)).resolves.toBe(1);
  await storage.remove(a);
  await expect(storage.get(a)).resolves.toBe(7);
  expect(storage.isPersistent).toBe(true);
});

it('clear removes only what it wrote, even across instances', async () => {
  const { adapter, values } = fake();
  values.set('app.own', 'keep');
  const first = new SecureStorageProvider(adapter);
  const second = new SecureStorageProvider(adapter);
  await Promise.all([first.set(1, a), second.set('x', b)]);
  await first.clear();
  expect([...values.keys()]).toEqual(['app.own']);
});

it('clear keeps the device ID, however often it is called', async () => {
  const { adapter, values } = fake();
  const storage = new SecureStorageProvider(adapter);
  await storage.set('id', createStorageKey<string>('syzygy.device.uuid'));
  await storage.set(1, a);
  await storage.clear();
  await storage.clear();
  expect(values.has('a')).toBe(false);
  expect(values.get('syzygy.device.uuid')).toBe('"id"');
});

it('passes adapter failures on and keeps working', async () => {
  const { adapter } = fake();
  let fail = true;
  const storage = new SecureStorageProvider({
    ...adapter,
    write: async (k, v) => {
      if (fail) throw new Error('locked');
      await adapter.write(k, v);
    },
  });
  await expect(storage.set(1, a)).rejects.toThrow('locked');
  fail = false;
  await storage.set(2, a);
  await expect(storage.get(a)).resolves.toBe(2);
});

it('without an adapter keeps values in memory and warns once', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const storage = new SecureStorageProvider();
  await storage.set('v', b);
  await storage.set('w', b);
  await expect(storage.get(b)).resolves.toBe('w');
  await expect(new SecureStorageProvider().get(b)).resolves.toBeUndefined();
  expect(storage.isPersistent).toBe(false);
  expect(warn).toHaveBeenCalledTimes(2);
  warn.mockRestore();
});
