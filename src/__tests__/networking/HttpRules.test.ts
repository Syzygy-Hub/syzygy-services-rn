import { createNetworkRequest, SyzygyErrorCode } from 'syzygy-foundation-rn';
import type { NetworkMethod, NetworkRequest } from 'syzygy-foundation-rn';

import { FetchNetworkClient, NetworkError, retryDelayMs } from '../../networking/NetworkClient';
import type { FetchFunction, FetchNetworkClientOptions } from '../../networking/NetworkClient';
import { startServer } from '../helpers/servers';
import type { TestServer } from '../helpers/servers';

const request = (
  url: string,
  method: NetworkMethod = 'GET',
  over: Partial<NetworkRequest> = {},
): NetworkRequest => createNetworkRequest({ url, method, headers: {}, ...over });

const fast = (options: FetchNetworkClientOptions = {}): FetchNetworkClient =>
  new FetchNetworkClient({ backoffClock: async () => undefined, ...options });

let server: TestServer;
let status = 200;
let headers: Record<string, string> = {};
beforeAll(async () => {
  server = await startServer({
    http: (r, res) => {
      if (r.path === '/hang') return;
      if (r.path === '/half') {
        res.writeHead(200, { 'Content-Length': '100' });
        res.write('partial');
        return;
      }
      if (r.path === '/drop') {
        res.writeHead(200, { 'Content-Length': '100' });
        res.write('partial', () => res.destroy());
        return;
      }
      res.writeHead(status, headers);
      res.end(status === 204 ? undefined : 'the body');
    },
  });
});
afterAll(() => server.close());
beforeEach(() => {
  status = 200;
  headers = {};
  server.requests.length = 0;
});

describe('retry rules', () => {
  it.each([
    ['retry-get', 'GET', 503, 3, {}, 4],
    ['retry-post', 'POST', 503, 3, {}, 1],
    ['retry-post-key', 'POST', 503, 1, { 'Idempotency-Key': 'k' }, 2],
    ['retry-zero', 'GET', 503, 0, {}, 1],
    ['retry-501', 'GET', 501, 3, {}, 1],
    ['http-422', 'GET', 422, 3, {}, 1],
    ['patch', 'PATCH', 503, 3, {}, 1],
    ['patch with key', 'PATCH', 503, 1, { 'idempotency-key': 'k' }, 2],
    ['put', 'PUT', 500, 1, {}, 2],
    ['delete', 'DELETE', 502, 1, {}, 2],
    ['head', 'HEAD', 504, 1, {}, 2],
    ['408', 'GET', 408, 1, {}, 2],
    ['429', 'GET', 429, 1, {}, 2],
    ['401', 'GET', 401, 3, {}, 1],
  ] as const)('%s', async (_id, method, code, maxRetries, h, attempts) => {
    status = code;
    const client = fast({ maxRetries });
    await expect(
      client.execute(request(server.url, method, { headers: { ...h } })),
    ).rejects.toMatchObject({ statusCode: code, message: `HTTP ${code}` });
    expect(server.requests).toHaveLength(attempts);
  });

  it('retries transport errors for GET only', async () => {
    for (const [method, attempts] of [
      ['GET', 4],
      ['POST', 1],
    ] as const) {
      const fetch = jest.fn().mockRejectedValue(new TypeError('fetch failed'));
      await expect(
        fast({ fetch }).execute(request('https://x.test', method)),
      ).rejects.toMatchObject({ code: SyzygyErrorCode.networkUnavailable });
      expect(fetch).toHaveBeenCalledTimes(attempts);
    }
  });

  it('does not retry or convert a cancellation from the app fetch', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const fetch = jest.fn().mockRejectedValue(abort);
    await expect(fast({ fetch }).execute(request('https://x.test'))).rejects.toMatchObject({
      code: SyzygyErrorCode.cancelled,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('uses a numeric Retry-After, capped, else jitter', async () => {
    expect(retryDelayMs(0, '2')).toBe(2000);
    expect(retryDelayMs(0, '600')).toBe(8000);
    expect(retryDelayMs(10, 'Fri, 25 Dec 2026 00:00:00 GMT')).toBeLessThan(8000);
    status = 429;
    headers = { 'Retry-After': '3' };
    const delays: number[] = [];
    const client = new FetchNetworkClient({
      maxRetries: 1,
      backoffClock: async (ms) => void delays.push(ms),
    });
    await expect(client.execute(request(server.url))).rejects.toThrow('HTTP 429');
    expect(delays).toEqual([3000]);
  });
});

describe('responses', () => {
  it.each([
    [401, 'unauthenticated'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [422, 'client_error_422'],
    [500, 'server_error_500'],
  ])('%i throws %s carrying headers and body', async (code, raw) => {
    status = code;
    headers = { 'X-Why': 'because' };
    const error = (await fast({ maxRetries: 0 })
      .execute(request(`${server.url}/x?token=abc`))
      .catch((e: unknown) => e)) as NetworkError;
    expect(error).toBeInstanceOf(NetworkError);
    expect(error.code.rawValue).toBe(raw);
    expect(error.message).toBe(`HTTP ${code}`);
    expect(error.headers?.['x-why']).toBe('because');
    expect(Buffer.from(error.body as Uint8Array).toString()).toBe('the body');
  });

  it('throws for a 3xx that is not followed', async () => {
    status = 304;
    await expect(fast().execute(request(server.url))).rejects.toMatchObject({
      statusCode: 304,
      code: { rawValue: 'redirect_304' },
    });
  });

  it('succeeds with an empty body', async () => {
    status = 204;
    const response = await fast().execute(request(server.url));
    expect(response.data.byteLength).toBe(0);
    status = 200;
    await expect(fast().execute(request(server.url, 'HEAD'))).resolves.toMatchObject({
      statusCode: 200,
    });
  });

  it.each(['/hang', '/half'])('times out on %s', async (path) => {
    const client = fast({ maxRetries: 0 });
    await expect(
      client.execute(request(server.url + path, 'GET', { timeoutSeconds: 0.2 })),
    ).rejects.toMatchObject({ code: SyzygyErrorCode.timeout });
  });

  it('times out even if the app fetch ignores the signal', async () => {
    const fetch: FetchFunction = () => new Promise(() => undefined);
    await expect(
      fast({ fetch, maxRetries: 0 }).execute(
        request('https://x.test', 'GET', { timeoutSeconds: 0.05 }),
      ),
    ).rejects.toMatchObject({ code: SyzygyErrorCode.timeout });
  });

  it('reports a connection dropped mid-body', async () => {
    await expect(
      fast({ maxRetries: 0 }).execute(request(`${server.url}/drop`)),
    ).rejects.toMatchObject({ code: SyzygyErrorCode.networkUnavailable });
  });
});

describe('dispose', () => {
  it('cancels an in-flight request and later calls', async () => {
    const client = fast();
    const pending = client.execute(request(`${server.url}/hang`));
    await new Promise((r) => setTimeout(r, 30));
    client.dispose();
    await expect(pending).rejects.toMatchObject({ code: SyzygyErrorCode.cancelled });
    await expect(client.execute(request(server.url))).rejects.toMatchObject({
      code: SyzygyErrorCode.cancelled,
    });
    expect(server.requests).toHaveLength(1);
  });

  it('interrupts a back-off wait', async () => {
    status = 503;
    const client = new FetchNetworkClient({ backoffClock: () => new Promise(() => undefined) });
    const pending = client.execute(request(server.url));
    await new Promise((r) => setTimeout(r, 30));
    client.dispose();
    await expect(pending).rejects.toMatchObject({ code: SyzygyErrorCode.cancelled });
  });
});

it('redacts the URL in logs', async () => {
  const lines: string[] = [];
  const log = (message: string, ...rest: unknown[]): void => {
    lines.push(message, JSON.stringify(rest));
  };
  const client = fast({
    logger: {
      log: jest.fn(),
      debug: log,
      info: log,
      warning: log,
      error: log,
      critical: log,
    },
  });
  await client.execute(
    request(`${server.url}/a?access_token=SECRET1&page=2`, 'GET', {
      headers: { Cookie: 'SECRET2' },
    }),
  );
  expect(lines.join()).toContain('access_token=<redacted>&page=2');
  expect(lines.join()).not.toMatch(/SECRET/);
});
