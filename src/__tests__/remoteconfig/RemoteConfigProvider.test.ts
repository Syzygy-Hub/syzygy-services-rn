import type { NetworkClientProtocol, NetworkRequest, NetworkResponse } from 'syzygy-foundation-rn';
import { createNetworkResponse } from 'syzygy-foundation-rn';

import { NetworkRemoteConfigProvider } from '../../remoteconfig/RemoteConfigProvider';
import { InMemoryRemoteConfigProvider } from '../../testing/InMemoryRemoteConfigProvider';

// ---------------------------------------------------------------------------
// InMemoryRemoteConfigProvider
// ---------------------------------------------------------------------------

describe('InMemoryRemoteConfigProvider', () => {
  it('returns undefined for a missing key with no default', () => {
    const provider = new InMemoryRemoteConfigProvider();
    expect(provider.getString('missing')).toBeUndefined();
    expect(provider.getNumber('missing')).toBeUndefined();
    expect(provider.getBoolean('missing')).toBeUndefined();
  });

  it('returns the default argument when key is missing', () => {
    const provider = new InMemoryRemoteConfigProvider();
    expect(provider.getString('x', 'fallback')).toBe('fallback');
    expect(provider.getNumber('x', 7)).toBe(7);
    expect(provider.getBoolean('x', true)).toBe(true);
  });

  it('round-trips a string value', () => {
    const provider = new InMemoryRemoteConfigProvider({ greeting: 'world' });
    expect(provider.getString('greeting')).toBe('world');
  });

  it('round-trips a number value', () => {
    const provider = new InMemoryRemoteConfigProvider({ count: 42 });
    expect(provider.getNumber('count')).toBe(42);
  });

  it('round-trips a boolean value', () => {
    const provider = new InMemoryRemoteConfigProvider({ flag: false });
    expect(provider.getBoolean('flag')).toBe(false);
  });

  it('setValue updates a stored value', () => {
    const provider = new InMemoryRemoteConfigProvider({ x: 'old' });
    provider.setValue('x', 'new');
    expect(provider.getString('x')).toBe('new');
  });

  it('lastFetchTime is undefined before fetch', () => {
    const provider = new InMemoryRemoteConfigProvider();
    expect(provider.lastFetchTime).toBeUndefined();
  });

  it('fetch sets lastFetchTime', async () => {
    const provider = new InMemoryRemoteConfigProvider();
    const before = Date.now();
    await provider.fetch();
    expect(provider.lastFetchTime).toBeGreaterThanOrEqual(before);
  });

  it('getBoolean returns undefined for a string value', () => {
    const provider = new InMemoryRemoteConfigProvider({ notBool: 'yes' });
    expect(provider.getBoolean('notBool')).toBeUndefined();
  });

  it('getString returns undefined for a number value', () => {
    const provider = new InMemoryRemoteConfigProvider({ count: 5 });
    expect(provider.getString('count')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// NetworkRemoteConfigProvider
// ---------------------------------------------------------------------------

function makeNetworkClient(responseBody: Record<string, unknown>): NetworkClientProtocol {
  return {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    execute: async (_req: NetworkRequest): Promise<NetworkResponse> => {
      const data = new TextEncoder().encode(JSON.stringify(responseBody));
      return {
        statusCode: 200,
        data,
        headers: { 'content-type': 'application/json' },
        isSuccess: true,
        isClientError: false,
        isServerError: false,
      };
    },
    dispose: () => undefined,
  };
}

describe('NetworkRemoteConfigProvider', () => {
  it('lastFetchTime is undefined before fetch', () => {
    const network = makeNetworkClient({});
    const provider = new NetworkRemoteConfigProvider({
      configUrl: 'https://example.com/config',
      network,
    });
    expect(provider.lastFetchTime).toBeUndefined();
  });

  it('fetch populates the cache and sets lastFetchTime', async () => {
    const network = makeNetworkClient({ featureFlag: true, title: 'Hello', retries: 3 });
    const provider = new NetworkRemoteConfigProvider({
      configUrl: 'https://example.com/config',
      network,
    });
    const before = Date.now();
    await provider.fetch();
    expect(provider.lastFetchTime).toBeGreaterThanOrEqual(before);
    expect(provider.getBoolean('featureFlag')).toBe(true);
    expect(provider.getString('title')).toBe('Hello');
    expect(provider.getNumber('retries')).toBe(3);
  });

  it('defaults are used before fetch', () => {
    const network = makeNetworkClient({});
    const provider = new NetworkRemoteConfigProvider({
      configUrl: 'https://example.com/config',
      network,
      defaults: { appName: 'Syzygy', maxItems: 10 },
    });
    expect(provider.getString('appName')).toBe('Syzygy');
    expect(provider.getNumber('maxItems')).toBe(10);
  });

  it('remote values override defaults after fetch', async () => {
    const network = makeNetworkClient({ maxItems: 99 });
    const provider = new NetworkRemoteConfigProvider({
      configUrl: 'https://example.com/config',
      network,
      defaults: { maxItems: 10 },
    });
    await provider.fetch();
    expect(provider.getNumber('maxItems')).toBe(99);
  });

  it('returns undefined for a missing key with no default', async () => {
    const network = makeNetworkClient({});
    const provider = new NetworkRemoteConfigProvider({
      configUrl: 'https://example.com/config',
      network,
    });
    await provider.fetch();
    expect(provider.getString('absent')).toBeUndefined();
  });

  it('fetch() handles network throw gracefully', async () => {
    const throwingNetwork: import('syzygy-foundation-rn').NetworkClientProtocol = {
      execute: jest.fn().mockRejectedValue(new Error('Network unreachable')),
      dispose: jest.fn(),
    };
    const provider = new NetworkRemoteConfigProvider({
      configUrl: 'https://example.com/config',
      network: throwingNetwork,
      defaults: { fallbackKey: 'fallbackValue' },
    });

    await expect(provider.fetch()).rejects.toThrow('Network unreachable');
    // Defaults should still be accessible after a failed fetch
    expect(provider.getString('fallbackKey')).toBe('fallbackValue');
  });
});

// ---------------------------------------------------------------------------
// NetworkRemoteConfigProvider — Cache TTL
// ---------------------------------------------------------------------------

describe('NetworkRemoteConfigProvider — cache TTL', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function makeCountingClient(responseBody: Record<string, unknown>) {
    let callCount = 0;
    const client: import('syzygy-foundation-rn').NetworkClientProtocol = {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      execute: async (_req: import('syzygy-foundation-rn').NetworkRequest) => {
        callCount++;
        const data = new TextEncoder().encode(JSON.stringify(responseBody));
        return {
          statusCode: 200,
          data,
          headers: { 'content-type': 'application/json' },
          isSuccess: true,
          isClientError: false,
          isServerError: false,
        };
      },
      dispose: () => undefined,
    };
    return { client, getCallCount: () => callCount };
  }

  it('second fetch within TTL returns cache without network call', async () => {
    const { client, getCallCount } = makeCountingClient({ x: 1 });
    const provider = new NetworkRemoteConfigProvider({
      configUrl: 'https://example.com/config',
      network: client,
      cacheTtlSeconds: 60,
    });

    await provider.fetch();
    await provider.fetch(); // should hit cache

    expect(getCallCount()).toBe(1);
  });

  it('fetch after TTL expires makes a new network call', async () => {
    const { client, getCallCount } = makeCountingClient({ x: 2 });
    const provider = new NetworkRemoteConfigProvider({
      configUrl: 'https://example.com/config',
      network: client,
      cacheTtlSeconds: 60,
    });

    await provider.fetch();
    // Advance time past the TTL
    jest.advanceTimersByTime(61 * 1000);
    await provider.fetch();

    expect(getCallCount()).toBe(2);
  });

  it('default TTL is 3600 seconds — cache valid for 1 hour', async () => {
    const { client, getCallCount } = makeCountingClient({ y: 'hello' });
    const provider = new NetworkRemoteConfigProvider({
      configUrl: 'https://example.com/config',
      network: client,
      // no cacheTtlSeconds — should default to 3600
    });

    await provider.fetch();
    // Advance 59 minutes — still within default TTL
    jest.advanceTimersByTime(59 * 60 * 1000);
    await provider.fetch();
    expect(getCallCount()).toBe(1);

    // Advance past 1 hour total
    jest.advanceTimersByTime(2 * 60 * 1000);
    await provider.fetch();
    expect(getCallCount()).toBe(2);
  });

  it('updates lastFetchTime only on network fetch, not cached hits', async () => {
    const { client } = makeCountingClient({ z: true });
    const provider = new NetworkRemoteConfigProvider({
      configUrl: 'https://example.com/config',
      network: client,
      cacheTtlSeconds: 300,
    });

    const before = Date.now();
    await provider.fetch();
    const firstFetchTime = provider.lastFetchTime!;
    expect(firstFetchTime).toBeGreaterThanOrEqual(before);

    jest.advanceTimersByTime(10_000);
    await provider.fetch(); // cached — should NOT update lastFetchTime
    expect(provider.lastFetchTime).toBe(firstFetchTime);
  });
});

describe('NetworkRemoteConfigProvider types and failures', () => {
  const respond = (text: string, statusCode = 200): NetworkClientProtocol => ({
    execute: async () =>
      createNetworkResponse({ statusCode, headers: {}, data: new TextEncoder().encode(text) }),
    dispose: (): void => undefined,
  });

  it('reads typed values without coercion (config-types)', async () => {
    const provider = new NetworkRemoteConfigProvider({
      configUrl: 'u',
      network: respond('{"n":5,"d":1.5,"b":true,"s":"5","o":{"a":[1]},"z":null}'),
    });
    await provider.fetch();
    expect(provider.getInt('n')).toBe(5);
    expect(provider.getNumber('d')).toBe(1.5);
    expect(provider.getBoolean('b')).toBe(true);
    expect(provider.getInt('s')).toBeUndefined();
    expect(provider.getInt('d')).toBeUndefined();
    expect(provider.getString('o', 'x')).toBe('x');
    expect(provider.getString('z', 'x')).toBe('x');
    expect(provider.getString('toString', 'x')).toBe('x');
  });

  it.each([
    ['[1]', 200],
    ['null', 200],
    ['"s"', 200],
    ['<html>', 200],
    ['{"n":2}', 500],
  ])('keeps the previous values for %s (%i)', async (text, statusCode) => {
    let network = respond('{"n":1}');
    const provider = new NetworkRemoteConfigProvider({
      configUrl: 'u',
      cacheTtlSeconds: 0,
      network: { execute: (r) => network.execute(r), dispose: (): void => undefined },
    });
    await provider.fetch();
    const at = provider.lastFetchTime;
    network = respond(text, statusCode);
    await expect(provider.fetch()).rejects.toThrow();
    expect(provider.getInt('n')).toBe(1);
    expect(provider.lastFetchTime).toBe(at);
  });
});

it('holds exactly the defaults plus the latest response', async () => {
  let body = '{"a":1,"b":2,"c":null}';
  const provider = new NetworkRemoteConfigProvider({
    configUrl: 'u',
    cacheTtlSeconds: 0,
    defaults: { b: 20, c: 30 },
    network: {
      execute: async () =>
        createNetworkResponse({
          statusCode: 200,
          headers: {},
          data: new TextEncoder().encode(body),
        }),
      dispose: (): void => undefined,
    },
  });
  await provider.fetch();
  expect([provider.getInt('a'), provider.getInt('b'), provider.getInt('c')]).toEqual([1, 2, 30]);
  body = '{}';
  await provider.fetch();
  expect([provider.getInt('a'), provider.getInt('b'), provider.getInt('c')]).toEqual([
    undefined,
    20,
    30,
  ]);
});
