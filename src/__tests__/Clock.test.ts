import {
  AuthState,
  createNetworkRequest,
  createNetworkResponse,
  createSyzygyTimestamp,
  SyzygyDuration,
} from 'syzygy-foundation-rn';
import type { LoggerProtocol, TimeProvider } from 'syzygy-foundation-rn';

import { JWTAuthProvider } from '../auth/AuthProvider';
import { utf8Encode } from '../internal/encoding';
import { AuthenticatedNetworkClient } from '../networking/AuthenticatedNetworkClient';
import { FetchNetworkClient } from '../networking/NetworkClient';
import { NetworkRemoteConfigProvider } from '../remoteconfig/RemoteConfigProvider';
import { InMemoryAnalyticsProvider } from '../testing/AnalyticsProviders';
import { InMemoryCrashReporter } from '../testing/CrashReporters';
import { InMemoryRemoteConfigProvider } from '../testing/InMemoryRemoteConfigProvider';
import { InMemoryStorageProvider } from '../testing/InMemoryStorageProvider';

/** A clock the test moves by hand, starting far from the real time. */
function clock(start = 1000): TimeProvider & { ms: number } {
  return {
    ms: start,
    now() {
      return createSyzygyTimestamp(this.ms);
    },
    since(timestamp) {
      return SyzygyDuration.milliseconds(this.ms - timestamp.millisecondsSinceEpoch);
    },
  };
}

const response = (body: unknown): ReturnType<typeof createNetworkResponse> =>
  createNetworkResponse({ statusCode: 200, headers: {}, data: utf8Encode(JSON.stringify(body)) });

const request = createNetworkRequest({ url: 'https://api.test/x', method: 'GET', headers: {} });

it('works out and checks token expiry from the injected clock', async () => {
  const time = clock();
  let refreshes = 0;
  const auth = new JWTAuthProvider({
    storage: new InMemoryStorageProvider(),
    timeProvider: time,
    refresh: { endpoint: 'https://auth.test/token' },
    network: {
      execute: async () => response({ access_token: `a${++refreshes}`, expires_in: 60 }),
      dispose: () => undefined,
    },
  });
  await auth.restore();
  auth.authenticate({
    accessToken: 'a0',
    refreshToken: 'r',
    expiresAt: createSyzygyTimestamp(2000),
  });
  const sent: string[] = [];
  const api = new AuthenticatedNetworkClient(
    {
      execute: async (r) => {
        sent.push(r.headers.Authorization);
        return response({});
      },
      dispose: () => undefined,
    },
    auth,
    ['api.test'],
    time,
  );

  await api.execute(request);
  time.ms = 2001;
  await api.execute(request);

  expect(sent).toEqual(['Bearer a0', 'Bearer a1']);
  expect(AuthState.token(auth.state)?.expiresAt?.millisecondsSinceEpoch).toBe(62_001);
});

it('restores a session as expired or not by the injected clock', async () => {
  const storage = new InMemoryStorageProvider();
  const first = new JWTAuthProvider({ storage });
  await first.restore();
  first.authenticate({ accessToken: 'a', expiresAt: createSyzygyTimestamp(5000) });
  await first.flush();
  for (const [now, kind] of [
    [4000, 'authenticated'],
    [6000, 'expired'],
  ] as const) {
    const auth = new JWTAuthProvider({ storage, timeProvider: clock(now) });
    await auth.restore();
    expect(auth.state.kind).toBe(kind);
  }
});

it('ages the remote config cache by the injected clock', async () => {
  const time = clock();
  let fetches = 0;
  const config = new NetworkRemoteConfigProvider({
    configUrl: 'https://config.test',
    cacheTtlSeconds: 10,
    timeProvider: time,
    network: {
      execute: async () => response({ n: ++fetches }),
      dispose: () => undefined,
    },
  });
  await config.fetch();
  expect(config.lastFetchTime).toBe(1000);
  time.ms = 10_999;
  await config.fetch();
  time.ms = 11_000;
  await config.fetch();
  expect([fetches, config.lastFetchTime]).toEqual([2, 11_000]);
});

it('stamps breadcrumbs, screen views and fetch times in the doubles', async () => {
  const time = clock(42);
  const crash = new InMemoryCrashReporter(time);
  crash.leaveBreadcrumb('b');
  const analytics = new InMemoryAnalyticsProvider(time);
  analytics.trackScreen('Home');
  const config = new InMemoryRemoteConfigProvider({}, time);
  await config.fetch();
  expect([
    crash.breadcrumbs[0].timestamp,
    analytics.events[0].timestamp.millisecondsSinceEpoch,
    config.lastFetchTime,
  ]).toEqual([42, 42, 42]);
});

it('measures the elapsed time in network logs with the injected clock', async () => {
  const time = clock();
  const elapsed: string[] = [];
  const logger = {
    debug: (_message: string, metadata?: Record<string, string>) => {
      if (metadata?.elapsedMs) elapsed.push(metadata.elapsedMs);
    },
  } as unknown as LoggerProtocol;
  const client = new FetchNetworkClient({
    logger,
    timeProvider: time,
    fetch: async () => {
      time.ms += 250;
      return {
        status: 200,
        headers: { forEach: () => undefined },
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    },
  });
  await client.execute(request);
  expect(elapsed).toEqual(['250']);
});
