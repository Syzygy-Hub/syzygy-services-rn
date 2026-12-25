import { createNetworkRequest, createSyzygyTimestamp, SyzygyErrorCode } from 'syzygy-foundation-rn';
import type { NetworkRequest } from 'syzygy-foundation-rn';

import { JWTAuthProvider } from '../../auth/AuthProvider';
import {
  AuthenticatedNetworkClient,
  isHostAllowed,
} from '../../networking/AuthenticatedNetworkClient';
import { FetchNetworkClient } from '../../networking/NetworkClient';
import type { FetchFunction } from '../../networking/NetworkClient';
import { InMemoryStorageProvider } from '../../testing/InMemoryStorageProvider';
import { startServer } from '../helpers/servers';
import type { TestServer } from '../helpers/servers';

const allowed = ['api.example.com'];
let api: TestServer;
let other: TestServer;
let statuses: number[] = [];
let refreshStatus = 200;
let refreshes = 0;

beforeAll(async () => {
  other = await startServer();
  api = await startServer({
    http: (r, res) => {
      if (r.path === '/token') {
        refreshes++;
        res.writeHead(refreshStatus);
        res.end(JSON.stringify({ access_token: `a${refreshes + 1}` }));
      } else if (r.path === '/redirect') {
        res.writeHead(302, { Location: `${other.url}/stolen` });
        res.end();
      } else {
        res.writeHead(statuses.shift() ?? 200);
        res.end('x');
      }
    },
  });
});
afterAll(async () => {
  await api.close();
  await other.close();
});
beforeEach(() => {
  statuses = [];
  refreshStatus = 200;
  refreshes = 0;
  api.requests.length = 0;
  other.requests.length = 0;
});

/** Sends https test hosts to the local server. */
const rewrite: FetchFunction = (url, init) =>
  fetch(url.replace(/^https?:\/\/[^/]+/, api.url), init);

function setup(expired = false): { client: AuthenticatedNetworkClient; auth: JWTAuthProvider } {
  const auth = new JWTAuthProvider({
    storage: new InMemoryStorageProvider(),
    refresh: { endpoint: `${api.url}/token` },
  });
  auth.authenticate({
    accessToken: 'a1',
    refreshToken: 'r1',
    expiresAt: createSyzygyTimestamp(Date.now() + (expired ? -1000 : 60_000)),
  });
  const base = new FetchNetworkClient({ fetch: rewrite, maxRetries: 0 });
  return { client: new AuthenticatedNetworkClient(base, auth, allowed), auth };
}

const request = (
  url = 'https://api.example.com/x',
  over: Partial<NetworkRequest> = {},
): NetworkRequest => createNetworkRequest({ url, method: 'GET', headers: {}, ...over });

const calls = (): (string | undefined)[] =>
  api.requests.filter((r) => r.path !== '/token').map((r) => r.headers.authorization);

describe('isHostAllowed', () => {
  it.each([
    ['authz-allowed', 'https://api.example.com/x', allowed, true],
    ['authz-other', 'https://evil.test/x', allowed, false],
    ['authz-http', 'http://api.example.com/x', allowed, false],
    ['authz-wildcard', 'https://example.com/x', ['*.example.com'], false],
    ['authz-suffix', 'https://badexample.com/x', ['*.example.com'], false],
    ['subdomain', 'https://a.b.example.com:8443/x', ['*.example.com'], true],
    ['case', 'HTTPS://API.Example.com', allowed, true],
    ['userinfo', 'https://api.example.com@evil.test/', allowed, false],
    ['userinfo 2', 'https://evil.test@api.example.com/', allowed, false],
    ['backslash', 'https://evil.test\\@api.example.com/', allowed, false],
    ['backslash path', 'https://evil.test\\.api.example.com/', ['*.api.example.com'], false],
    ['tab', 'https://api.example\t.com/', allowed, false],
    ['encoded', 'https://api%2Eexample.com/', allowed, false],
    ['fragment', 'https://evil.test#@api.example.com', allowed, false],
    ['query', 'https://evil.test?u=https://api.example.com', allowed, false],
    ['relative', '//api.example.com/x', allowed, false],
    ['bare star', 'https://api.example.com/', ['*.'], false],
  ] as const)('%s', (_id, url, hosts, expected) => {
    expect(isHostAllowed(url, hosts)).toBe(expected);
  });
});

describe('AuthenticatedNetworkClient', () => {
  it('adds the token only for allowed https hosts', async () => {
    const { client } = setup();
    await client.execute(request());
    await client.execute(request('https://evil.test/x'));
    await client.execute(request('http://api.example.com/x'));
    expect(calls()).toEqual(['Bearer a1', undefined, undefined]);
  });

  it('never overwrites a caller header, and does not refresh for it', async () => {
    const { client } = setup();
    statuses = [401];
    await expect(
      client.execute(request(undefined, { headers: { authorization: 'Basic me' } })),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(calls()).toEqual(['Basic me']);
    expect(refreshes).toBe(0);
  });

  it('refreshes once and resends once, POST included', async () => {
    const { client } = setup();
    statuses = [401];
    await client.execute(request(undefined, { method: 'POST' }));
    expect(calls()).toEqual(['Bearer a1', 'Bearer a2']);
    expect(refreshes).toBe(1);
  });

  it('throws a second 401 (authz-401)', async () => {
    const { client } = setup();
    statuses = [401, 401];
    await expect(client.execute(request())).rejects.toMatchObject({ statusCode: 401 });
    expect(calls()).toHaveLength(2);
    expect(refreshes).toBe(1);
  });

  it('concurrent 401s share one refresh', async () => {
    const { client } = setup();
    statuses = [401, 401];
    await Promise.all([client.execute(request()), client.execute(request())]);
    expect(refreshes).toBe(1);
    expect(calls()).toHaveLength(4);
  });

  it('uses a token that already changed, without refreshing', async () => {
    const { client, auth } = setup();
    statuses = [401];
    const base: FetchFunction = (url, init) => {
      if (calls().length === 0) auth.authenticate({ accessToken: 'b1' });
      return rewrite(url, init);
    };
    const own = new AuthenticatedNetworkClient(
      new FetchNetworkClient({ fetch: base }),
      auth,
      allowed,
    );
    // The first request is built with a1 before the token changes.
    await own.execute(request());
    expect(calls()).toEqual(['Bearer a1', 'Bearer b1']);
    expect(refreshes).toBe(0);
    client.dispose();
  });

  it('refreshes an expired token before sending', async () => {
    const { client } = setup(true);
    await client.execute(request());
    expect(calls()).toEqual(['Bearer a2']);
  });

  it('throws the original 401 when the refresh fails', async () => {
    const { client, auth } = setup();
    statuses = [401];
    refreshStatus = 401;
    await expect(client.execute(request())).rejects.toMatchObject({
      name: 'NetworkError',
      message: 'HTTP 401',
    });
    expect(calls()).toHaveLength(1);
    expect(auth.state.kind).toBe('unauthenticated');
  });

  it('handles a wrapped client that returns 401 instead of throwing', async () => {
    const { auth } = setup();
    const execute = jest.fn().mockResolvedValue({ statusCode: 401, headers: {}, data: null });
    const client = new AuthenticatedNetworkClient({ execute, dispose: jest.fn() }, auth, allowed);
    await expect(client.execute(request())).rejects.toMatchObject({ statusCode: 401 });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('does not leak the header through a cross-origin redirect (Node fetch)', async () => {
    const { client } = setup();
    await client.execute(request('https://api.example.com/redirect'));
    expect(calls()).toEqual(['Bearer a1']);
    expect(other.requests).toHaveLength(1);
    expect(other.requests[0].headers.authorization).toBeUndefined();
  });

  it('dispose cancels callers but leaves the wrapped client open', async () => {
    const { auth } = setup();
    const base = {
      execute: jest.fn(() => new Promise<never>(() => undefined)),
      dispose: jest.fn(),
    };
    const client = new AuthenticatedNetworkClient(base, auth, allowed);
    const pending = client.execute(request());
    client.dispose();
    await expect(pending).rejects.toMatchObject({ code: SyzygyErrorCode.cancelled });
    await expect(client.execute(request())).rejects.toMatchObject({
      code: SyzygyErrorCode.cancelled,
    });
    expect(base.dispose).not.toHaveBeenCalled();
  });
});
