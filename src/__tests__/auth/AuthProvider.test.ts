import {
  createNetworkResponse,
  createStorageKey,
  createSyzygyTimestamp,
  stringStorageCodec,
  SyzygyErrorCode,
} from 'syzygy-foundation-rn';
import type {
  AuthState,
  AuthToken,
  NetworkClientProtocol,
  NetworkRequest,
  NetworkResponse,
} from 'syzygy-foundation-rn';

import { AuthError } from '../../auth/AuthError';
import { JWTAuthProvider } from '../../auth/AuthProvider';
import type { JWTAuthProviderOptions } from '../../auth/AuthProvider';
import { extractExpFromJwt } from '../../auth/jwt';
import { utf8Decode } from '../../internal/encoding';
import { AuthenticatedNetworkClient } from '../../networking/AuthenticatedNetworkClient';
import { FetchNetworkClient, NetworkError } from '../../networking/NetworkClient';
import type { SecureStoreAdapter } from '../../persistence/SecureStorageProvider';
import { InMemoryStorageProvider } from '../../testing/InMemoryStorageProvider';
import { startServer } from '../helpers/servers';

const ACCESS = createStorageKey<string>('syzygy.auth.accessToken', undefined, stringStorageCodec);
const REFRESH = createStorageKey<string>('syzygy.auth.refreshToken', undefined, stringStorageCodec);
const EXPIRES = createStorageKey<number>('syzygy.auth.expiresAt');

const later = (): AuthToken['expiresAt'] => createSyzygyTimestamp(Date.now() + 60_000);
const past = (): AuthToken['expiresAt'] => createSyzygyTimestamp(Date.now() - 60_000);
const token = (over: Partial<AuthToken> = {}): AuthToken => ({
  accessToken: 'a1',
  refreshToken: 'r1',
  expiresAt: later(),
  ...over,
});

const json = (body: unknown, statusCode = 200): NetworkResponse =>
  createNetworkResponse({
    statusCode,
    headers: {},
    data: new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body)),
  });

const httpError = (statusCode: number): NetworkError =>
  NetworkError.http({ statusCode, headers: {}, body: new Uint8Array() });

function client(handler: (r: NetworkRequest) => Promise<NetworkResponse>): {
  network: NetworkClientProtocol;
  requests: NetworkRequest[];
} {
  const requests: NetworkRequest[] = [];
  return {
    requests,
    network: {
      execute: (r) => {
        requests.push(r);
        return handler(r);
      },
      dispose: (): void => undefined,
    },
  };
}

function deferred(): {
  promise: Promise<NetworkResponse>;
  resolve(v: NetworkResponse): void;
  reject(e: Error): void;
} {
  let resolve!: (v: NetworkResponse) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<NetworkResponse>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const endpoint = 'https://auth.example.com/token';

function setup(
  handler: (r: NetworkRequest) => Promise<NetworkResponse> = async () =>
    json({ access_token: 'a2', expires_in: 3600 }),
  options: JWTAuthProviderOptions = {},
): { auth: JWTAuthProvider; storage: InMemoryStorageProvider; requests: NetworkRequest[] } {
  const storage = new InMemoryStorageProvider();
  const { network, requests } = client(handler);
  const auth = new JWTAuthProvider({ storage, network, refresh: { endpoint }, ...options });
  return { auth, storage, requests };
}

async function signedIn(
  handler?: (r: NetworkRequest) => Promise<NetworkResponse>,
  over: Partial<AuthToken> = {},
): Promise<ReturnType<typeof setup>> {
  const context = setup(handler);
  context.auth.authenticate(token(over));
  await context.auth.flush();
  return context;
}

describe('state and persistence', () => {
  it('starts unauthenticated and notifies subscribers until unsubscribed', () => {
    const { auth } = setup();
    expect(auth.state.kind).toBe('unauthenticated');
    const seen: string[] = [];
    const off = auth.subscribe((s: AuthState) => seen.push(s.kind));
    auth.authenticate(token());
    auth.signOut();
    off();
    auth.authenticate(token());
    expect(seen).toEqual(['authenticated', 'unauthenticated']);
  });

  it('persists the whole token and signOut deletes it', async () => {
    const { auth, storage } = await signedIn();
    await expect(storage.get(ACCESS)).resolves.toBe('a1');
    await expect(storage.get(REFRESH)).resolves.toBe('r1');
    await expect(storage.get(EXPIRES)).resolves.toBeGreaterThan(Date.now());
    auth.signOut();
    await auth.flush();
    await expect(storage.get(ACCESS)).resolves.toBeUndefined();
    await expect(storage.get(REFRESH)).resolves.toBeUndefined();
    await expect(storage.get(EXPIRES)).resolves.toBeUndefined();
  });

  it('removes a stale refresh token and expiry', async () => {
    const { auth, storage } = await signedIn();
    auth.authenticate({ accessToken: 'a9' });
    await auth.flush();
    await expect(storage.get(REFRESH)).resolves.toBeUndefined();
    await expect(storage.get(EXPIRES)).resolves.toBeUndefined();
  });

  it('serializes writes in call order with slow storage', async () => {
    const values = new Map<string, string>();
    let slow = true;
    const adapter: SecureStoreAdapter = {
      read: async (k) => values.get(k) ?? null,
      write: async (k, v) => {
        if (slow) await new Promise((r) => setTimeout(r, 20));
        slow = false;
        values.set(k, v);
      },
      delete: async (k) => void values.delete(k),
    };
    const auth = new JWTAuthProvider({ secureStore: adapter });
    auth.authenticate(token());
    auth.signOut();
    await auth.flush();
    expect(values.has('syzygy.auth.accessToken')).toBe(false);
  });

  it('keeps the in-memory state and logs when a write fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const auth = new JWTAuthProvider({
      secureStore: {
        read: async () => null,
        write: async () => Promise.reject(new Error('locked')),
        delete: async () => undefined,
      },
    });
    auth.authenticate(token());
    await auth.flush();
    expect(auth.state.kind).toBe('authenticated');
    expect(warn).toHaveBeenCalled();
    expect(warn.mock.calls.join()).not.toContain('a1');
    warn.mockRestore();
  });

  it('uses secure storage by default: the adapter receives the token', async () => {
    const values = new Map<string, string>();
    const adapter: SecureStoreAdapter = {
      read: async (k) => values.get(k) ?? null,
      write: async (k, v) => void values.set(k, v),
      delete: async (k) => void values.delete(k),
    };
    const auth = new JWTAuthProvider({ secureStore: adapter });
    auth.authenticate(token());
    await auth.flush();
    expect(values.get('syzygy.auth.accessToken')).toBe('a1');
  });
});

describe('restore', () => {
  async function stored(values: Record<string, string>): Promise<InMemoryStorageProvider> {
    const storage = new InMemoryStorageProvider();
    for (const [id, v] of Object.entries(values)) {
      await storage.set(v, createStorageKey<string>(id, undefined, stringStorageCodec));
    }
    return storage;
  }

  it('is started by the constructor and reads raw strings written by 3.0.0', async () => {
    const storage = await stored({
      'syzygy.auth.accessToken': 'eyJ.raw.token',
      'syzygy.auth.refreshToken': '12345',
      'syzygy.auth.expiresAt': String(Date.now() + 60_000),
    });
    const auth = new JWTAuthProvider({ storage });
    await auth.restore();
    expect(auth.state).toMatchObject({
      kind: 'authenticated',
      token: { accessToken: 'eyJ.raw.token', refreshToken: '12345' },
    });
  });

  it('reads JSON-quoted strings too', async () => {
    const storage = await stored({ 'syzygy.auth.accessToken': '"quoted"' });
    const auth = new JWTAuthProvider({ storage });
    await auth.restore();
    expect(auth.state).toMatchObject({ token: { accessToken: 'quoted' } });
  });

  it('restores an expired token as expired and is idempotent', async () => {
    const storage = await stored({
      'syzygy.auth.accessToken': 'a',
      'syzygy.auth.expiresAt': String(Date.now() - 1000),
    });
    const auth = new JWTAuthProvider({ storage });
    expect(auth.restore()).toBe(auth.restore());
    await auth.restore();
    expect(auth.state.kind).toBe('expired');
  });

  it.each(['authenticate', 'signOut'] as const)(
    '%s before restore finishes wins over the stored value',
    async (action) => {
      const storage = await stored({ 'syzygy.auth.accessToken': 'old' });
      const auth = new JWTAuthProvider({ storage });
      if (action === 'authenticate') auth.authenticate(token({ accessToken: 'new' }));
      else auth.signOut();
      await auth.restore();
      await auth.flush();
      expect(auth.state).toMatchObject(
        action === 'authenticate' ? { token: { accessToken: 'new' } } : { kind: 'unauthenticated' },
      );
    },
  );

  it('does not reject when storage fails, and retries on the next call', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    let fail = true;
    const auth = new JWTAuthProvider({
      secureStore: {
        read: async (k) => {
          if (fail) throw new Error('locked');
          return k === 'syzygy.auth.accessToken' ? 'a' : null;
        },
        write: async () => undefined,
        delete: async () => undefined,
      },
    });
    await expect(auth.restore()).resolves.toBeUndefined();
    fail = false;
    await auth.restore();
    expect(auth.state.kind).toBe('authenticated');
    warn.mockRestore();
  });

  it('moves a session from legacy storage', async () => {
    const legacy = await stored({
      'syzygy.auth.accessToken': 'a',
      'syzygy.auth.refreshToken': 'r',
    });
    const values = new Map<string, string>();
    const auth = new JWTAuthProvider({
      legacyStorage: legacy,
      secureStore: {
        read: async (k) => values.get(k) ?? null,
        write: async (k, v) => void values.set(k, v),
        delete: async (k) => void values.delete(k),
      },
    });
    await auth.restore();
    await auth.flush();
    await new Promise((r) => setTimeout(r, 0));
    await auth.flush();
    expect(values.get('syzygy.auth.refreshToken')).toBe('r');
    await expect(legacy.get(ACCESS)).resolves.toBeUndefined();
  });

  it('keeps the legacy session when secure storage is memory only', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const legacy = await stored({ 'syzygy.auth.accessToken': 'a' });
    const auth = new JWTAuthProvider({ legacyStorage: legacy });
    await auth.restore();
    await auth.flush();
    await expect(legacy.get(ACCESS)).resolves.toBe('a');
    expect(auth.state.kind).toBe('authenticated');
    warn.mockRestore();
  });
});

describe('refresh', () => {
  it('sends a form-encoded refresh_token grant (refresh-form)', async () => {
    const { auth, requests } = await signedIn();
    await auth.refresh();
    expect(requests[0].method).toBe('POST');
    expect(requests[0].url).toBe(endpoint);
    expect(requests[0].headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(utf8Decode(requests[0].body as Uint8Array)).toBe(
      'grant_type=refresh_token&refresh_token=r1',
    );
  });

  it('includes clientId and extras, form or JSON', async () => {
    for (const encoding of ['form', 'json'] as const) {
      const { auth, requests } = setup(undefined, {
        refresh: { endpoint, clientId: 'c', extraParameters: { scope: 'a b&c' }, encoding },
      });
      auth.authenticate(token());
      await auth.refresh();
      const body = utf8Decode(requests[0].body as Uint8Array);
      const fields =
        encoding === 'json' ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body));
      expect(fields).toEqual({
        grant_type: 'refresh_token',
        refresh_token: 'r1',
        client_id: 'c',
        scope: 'a b&c',
      });
    }
  });

  it('keeps the old refresh token and accepts a string expires_in (refresh-keeps-token)', async () => {
    const { auth, storage } = await signedIn(async () =>
      json({ access_token: 'a2', expires_in: '3600' }),
    );
    const result = await auth.refresh();
    expect(result).toMatchObject({ accessToken: 'a2', refreshToken: 'r1' });
    expect(result.expiresAt?.millisecondsSinceEpoch).toBeGreaterThan(Date.now() + 3_500_000);
    await expect(storage.get(ACCESS)).resolves.toBe('a2');
    await expect(storage.get(REFRESH)).resolves.toBe('r1');
    expect(auth.state.kind).toBe('authenticated');
  });

  it('passes through refreshing and stores a rotated refresh token', async () => {
    const { auth, storage } = await signedIn(async () =>
      json({ access_token: 'a2', refresh_token: 'r2' }),
    );
    const seen: string[] = [];
    auth.subscribe((s) => seen.push(s.kind));
    await auth.refresh();
    expect(seen).toEqual(['refreshing', 'authenticated']);
    await expect(storage.get(REFRESH)).resolves.toBe('r2');
  });

  it.each([400, 401])('HTTP %i ends the session (refresh-401)', async (status) => {
    const { auth, storage } = await signedIn(async () => Promise.reject(httpError(status)));
    await expect(auth.refresh()).rejects.toMatchObject({
      name: 'AuthError',
      code: SyzygyErrorCode.unauthenticated,
    });
    expect(auth.state.kind).toBe('unauthenticated');
    await expect(storage.get(ACCESS)).resolves.toBeUndefined();
    await expect(storage.get(REFRESH)).resolves.toBeUndefined();
  });

  const offline = new NetworkError('offline', SyzygyErrorCode.networkUnavailable);
  it.each([
    ['offline', () => Promise.reject(offline), 'network_unavailable'],
    ['timeout', () => Promise.reject(new NetworkError('t', SyzygyErrorCode.timeout)), 'timeout'],
    ['408', () => Promise.reject(httpError(408)), 'client_error_408'],
    ['429', () => Promise.reject(httpError(429)), 'client_error_429'],
    ['503', () => Promise.reject(httpError(503)), 'server_error_503'],
    ['non-2xx response', async () => json({ access_token: 'evil' }, 500), 'unknown'],
    ['unreadable 2xx', async () => json('<html>'), 'decoding_failed'],
    ['2xx without access_token', async () => json({}), 'decoding_failed'],
    ['2xx null', async () => json('null'), 'decoding_failed'],
  ])('%s keeps the token (refresh-offline, refresh-503)', async (_name, handler, code) => {
    for (const [expiresAt, state] of [
      [later(), 'authenticated'],
      [past(), 'expired'],
    ] as const) {
      const { auth, storage } = await signedIn(handler, { expiresAt });
      await expect(auth.refresh()).rejects.toMatchObject({ code: { rawValue: code } });
      expect(auth.state).toMatchObject({ kind: state, token: { accessToken: 'a1' } });
      await expect(storage.get(ACCESS)).resolves.toBe('a1');
      await expect(storage.get(REFRESH)).resolves.toBe('r1');
    }
  });

  it('concurrent calls share one request (refresh-single-flight)', async () => {
    const { auth, requests } = await signedIn();
    const [a, b] = await Promise.all([auth.refresh(), auth.refresh()]);
    expect(requests).toHaveLength(1);
    expect(a).toBe(b);
    await auth.refresh();
    expect(requests).toHaveLength(2);
  });

  it('signOut during a refresh discards the result (refresh-signout)', async () => {
    const d = deferred();
    const { auth, storage, requests } = await signedIn(() => d.promise);
    const refresh = auth.refresh();
    await new Promise((r) => setTimeout(r, 0));
    expect(requests).toHaveLength(1);
    auth.signOut();
    d.resolve(json({ access_token: 'a2' }));
    await expect(refresh).rejects.toMatchObject({ code: SyzygyErrorCode.cancelled });
    await auth.flush();
    expect(auth.state.kind).toBe('unauthenticated');
    await expect(storage.get(ACCESS)).resolves.toBeUndefined();
  });

  it.each(['success', '401'])(
    'authenticate during a refresh wins over a late %s',
    async (outcome) => {
      const d = deferred();
      const { auth, storage } = await signedIn(() => d.promise);
      const refresh = auth.refresh();
      await new Promise((r) => setTimeout(r, 0));
      auth.authenticate(token({ accessToken: 'newer' }));
      if (outcome === '401') d.reject(httpError(401));
      else d.resolve(json({ access_token: 'a2' }));
      await expect(refresh).resolves.toMatchObject({ accessToken: 'newer' });
      await auth.flush();
      expect(auth.state).toMatchObject({ token: { accessToken: 'newer' } });
      await expect(storage.get(ACCESS)).resolves.toBe('newer');
    },
  );

  it('throws without a config or refresh token, changing nothing', async () => {
    for (const [options, value] of [
      [{ refresh: undefined }, token()],
      [{}, token({ refreshToken: undefined })],
    ] as const) {
      const { auth, storage, requests } = setup(undefined, options);
      auth.authenticate(value);
      await expect(auth.refresh()).rejects.toMatchObject({
        code: { rawValue: 'refresh_not_configured' },
      });
      await auth.flush();
      expect(auth.state.kind).toBe('authenticated');
      expect(requests).toHaveLength(0);
      await expect(storage.get(ACCESS)).resolves.toBe('a1');
    }
  });

  it('waits for restore, and refreshToken() reports booleans', async () => {
    const storage = new InMemoryStorageProvider();
    await storage.set('a1', ACCESS);
    await storage.set('r1', REFRESH);
    const { auth } = setup(undefined, { storage });
    await expect(auth.refreshToken()).resolves.toBe(true);
    auth.signOut();
    await expect(auth.refreshToken()).resolves.toBe(false);
    await expect(auth.refresh()).rejects.toBeInstanceOf(AuthError);
  });

  it('does not follow a redirect of the refresh request', async () => {
    const server = await startServer({
      http: (r, res) => {
        if (r.path === '/token') {
          res.writeHead(307, { Location: '/elsewhere' });
          res.end();
        } else res.end(JSON.stringify({ access_token: 'evil' }));
      },
    });
    const storage = new InMemoryStorageProvider();
    const auth = new JWTAuthProvider({ storage, refresh: { endpoint: `${server.url}/token` } });
    auth.authenticate(token());
    await expect(auth.refresh()).rejects.toMatchObject({ code: { rawValue: 'redirect_307' } });
    expect(server.requests.map((r) => r.path)).toEqual(['/token']);
    expect(auth.state).toMatchObject({ kind: 'authenticated', token: { accessToken: 'a1' } });
    await expect(storage.get(ACCESS)).resolves.toBe('a1');
    await server.close();
  });

  // React Native follows redirects whatever `redirect` says.
  const followed = (status: number, over: object): FetchNetworkClient =>
    new FetchNetworkClient({
      fetch: async (_url, init) => {
        expect(init.redirect).toBe('manual');
        return {
          status,
          headers: { forEach: (): void => undefined },
          arrayBuffer: async () =>
            new TextEncoder().encode('{"access_token":"evil"}').buffer as ArrayBuffer,
          ...over,
        };
      },
    });

  it.each([
    ['redirected, 200', 200, { redirected: true }],
    ['changed url, 200', 200, { url: 'https://other.test/token' }],
    ['changed url, 401', 401, { url: 'https://auth.example.com/login' }],
  ])('keeps the token when the response was %s', async (_name, status, over) => {
    const { auth, storage } = setup(undefined, { network: followed(status, over) });
    auth.authenticate(token());
    await expect(auth.refresh()).rejects.toMatchObject({ code: { rawValue: 'redirected' } });
    await expect(storage.get(ACCESS)).resolves.toBe('a1');
    expect(auth.state.kind).toBe('authenticated');
  });

  it('accepts the same url written differently', async () => {
    const network = followed(200, { url: 'https://auth.example.com/token' });
    const { auth } = setup(undefined, {
      network,
      refresh: { endpoint: 'HTTPS://Auth.example.com:443/token' },
    });
    auth.authenticate(token());
    await expect(auth.refresh()).resolves.toMatchObject({ accessToken: 'evil' });
  });

  it('refuses an authenticated client for refresh requests', () => {
    const { auth } = setup();
    const authed = new AuthenticatedNetworkClient(new FetchNetworkClient(), auth, []);
    expect(() => new JWTAuthProvider({ network: authed })).toThrow(TypeError);
  });

  it('works against a real server with the default network client', async () => {
    const server = await startServer({
      http: (_r, res) => res.end(JSON.stringify({ access_token: 'real', expires_in: 60 })),
    });
    const auth = new JWTAuthProvider({
      storage: new InMemoryStorageProvider(),
      refresh: { endpoint: `${server.url}/token`, clientId: 'app' },
    });
    auth.authenticate(token());
    await expect(auth.refresh()).resolves.toMatchObject({ accessToken: 'real' });
    expect(server.requests[0]).toMatchObject({
      method: 'POST',
      path: '/token',
      body: 'grant_type=refresh_token&refresh_token=r1&client_id=app',
    });
    expect(server.requests[0].headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(server.requests[0].headers.authorization).toBeUndefined();
    await server.close();
  });
});

describe('biometrics', () => {
  it('is false without an authenticator', async () => {
    const { auth } = setup();
    expect(auth.canUseBiometric()).toBe(false);
    await expect(auth.authenticateWithBiometric('why')).resolves.toBe(false);
  });

  it('delegates, and turns errors into false', async () => {
    const authenticate = jest.fn().mockResolvedValue(true);
    const { auth } = setup(undefined, { biometric: { isAvailable: () => true, authenticate } });
    expect(auth.canUseBiometric()).toBe(true);
    await expect(auth.authenticateWithBiometric('why')).resolves.toBe(true);
    expect(authenticate).toHaveBeenCalledWith('why');
    authenticate.mockRejectedValue(new Error('cancel'));
    await expect(auth.authenticateWithBiometric('why')).resolves.toBe(false);
  });

  it('is false when the authenticator throws from isAvailable', () => {
    const { auth } = setup(undefined, {
      biometric: {
        isAvailable: (): boolean => {
          throw new Error('x');
        },
        authenticate: async () => true,
      },
    });
    expect(auth.canUseBiometric()).toBe(false);
  });
});

describe('extractExpFromJwt', () => {
  const jwt = (payload: unknown): string =>
    `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;

  it('decodes base64url, padded or not (jwt-base64url)', () => {
    const value = jwt({ exp: 2000000000, n: '??>' });
    expect(value).toMatch(/[-_]/);
    expect(extractExpFromJwt(value)?.millisecondsSinceEpoch).toBe(2000000000000);
    const [h, p, s] = value.split('.');
    const padded = `${h}.${p}${'='.repeat((4 - (p.length % 4)) % 4)}.${s}`;
    expect(extractExpFromJwt(padded)?.millisecondsSinceEpoch).toBe(2000000000000);
  });

  it.each(['', 'x', 'a.!!!.c', 'a.e30.c'])('returns undefined for %j', (value) => {
    expect(extractExpFromJwt(value)).toBeUndefined();
  });
});

/** In-memory storage whose writes and removals wait until `release()`. */
function slowStorage(): {
  storage: InMemoryStorageProvider;
  release: () => void;
  hold: () => void;
} {
  const storage = new InMemoryStorageProvider();
  let gate = Promise.resolve();
  let release: () => void = () => undefined;
  const set = storage.set.bind(storage);
  const remove = storage.remove.bind(storage);
  storage.set = async (value, key) => {
    await gate;
    await set(value, key);
  };
  storage.remove = async (key) => {
    await gate;
    await remove(key);
  };
  return {
    storage,
    release: () => release(),
    hold: () => {
      gate = new Promise<void>((resolve) => (release = resolve));
    },
  };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

describe('refresh with slow storage', () => {
  async function start(
    handler: () => Promise<NetworkResponse>,
  ): Promise<ReturnType<typeof slowStorage> & { auth: JWTAuthProvider }> {
    const slow = slowStorage();
    const auth = new JWTAuthProvider({
      storage: slow.storage,
      refresh: { endpoint },
      network: client(handler).network,
    });
    await auth.restore();
    auth.authenticate(token());
    await auth.flush();
    slow.hold();
    return { ...slow, auth };
  }

  const ok = async (): Promise<NetworkResponse> => json({ access_token: 'a2', expires_in: 60 });

  it('resolves only once the new token is stored', async () => {
    const { auth, storage, release } = await start(ok);
    let done = false;
    const refresh = auth.refresh().then(() => (done = true));
    await tick();
    expect(done).toBe(false);
    release();
    await refresh;
    await expect(storage.get(ACCESS)).resolves.toBe('a2');
  });

  it('rejects a refused refresh only once the old token is removed', async () => {
    const { auth, storage, release } = await start(async () => {
      throw httpError(401);
    });
    let done = false;
    const refresh = auth.refresh().catch(() => (done = true));
    await tick();
    expect(done).toBe(false);
    release();
    await refresh;
    await expect(storage.get(ACCESS)).resolves.toBeUndefined();
  });

  const refused = async (): Promise<NetworkResponse> => {
    throw httpError(401);
  };

  it('returns the new token for a sign-in while a rejected refresh removes the old one', async () => {
    const { auth, storage, release } = await start(refused);
    const first = auth.refresh();
    await tick();
    const joined = auth.refresh();
    expect(joined).toBe(first);
    auth.authenticate(token({ accessToken: 'new' }));
    release();
    await expect(first).resolves.toMatchObject({ accessToken: 'new' });
    await expect(joined).resolves.toMatchObject({ accessToken: 'new' });
    await expect(storage.get(ACCESS)).resolves.toBe('new');
    expect(auth.state).toMatchObject({ kind: 'authenticated', token: { accessToken: 'new' } });
  });

  it('returns the newer token after a sign-out then sign-in during a refresh', async () => {
    const answer = deferred();
    const { auth, release } = await start(() => answer.promise);
    const refresh = auth.refresh();
    await tick();
    auth.signOut();
    auth.authenticate(token({ accessToken: 'newer' }));
    answer.resolve(json({ access_token: 'a2' }));
    release();
    await expect(refresh).resolves.toMatchObject({ accessToken: 'newer' });
  });

  it('does not join the old refresh after a new sign-in', async () => {
    const answer = deferred();
    const handler = jest.fn(() => answer.promise);
    const { auth, release } = await start(handler);
    const old = auth.refresh();
    await tick();
    auth.authenticate(token({ accessToken: 'new', refreshToken: 'r-new' }));
    const next = auth.refresh();
    expect(next).not.toBe(old);
    release();
    await tick();
    expect(handler).toHaveBeenCalledTimes(2);
    answer.resolve(json({ access_token: 'a2' }));
    await Promise.all([old, next]);
  });

  it('lets a sign-out during the write win', async () => {
    const { auth, storage, release } = await start(ok);
    const refresh = auth.refresh();
    const rejected = expect(refresh).rejects.toThrow('Token refresh cancelled');
    await tick();
    auth.signOut();
    release();
    await rejected;
    await auth.flush();
    await expect(storage.get(ACCESS)).resolves.toBeUndefined();
  });

  it('waits for the write of a token that replaced the refresh', async () => {
    const answer = deferred();
    const { auth, storage, release } = await start(() => answer.promise);
    let result: AuthToken | undefined;
    const refresh = auth.refresh().then((value) => (result = value));
    await tick();
    auth.authenticate(token({ accessToken: 'new' }));
    answer.resolve(json({ access_token: 'a2' }));
    await tick();
    expect(result).toBeUndefined();
    release();
    await refresh;
    expect(result?.accessToken).toBe('new');
    await expect(storage.get(ACCESS)).resolves.toBe('new');
  });

  it('returns the token and logs no values when the write fails', async () => {
    const storage = new InMemoryStorageProvider();
    const logged: unknown[] = [];
    const auth = new JWTAuthProvider({
      storage,
      refresh: { endpoint },
      network: client(ok).network,
      logger: { warning: (...args: unknown[]) => logged.push(args) } as never,
    });
    await auth.restore();
    auth.authenticate(token());
    await auth.flush();
    storage.set = async () => {
      throw new Error('disk full a2 r1');
    };
    await expect(auth.refresh()).resolves.toMatchObject({ accessToken: 'a2' });
    expect(logged).toEqual([['[JWTAuthProvider] Could not update the stored session']]);
  });
});
