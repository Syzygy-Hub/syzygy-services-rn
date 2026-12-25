/** Every implementation satisfies its contract (checked by the compiler and at runtime). */
import type {
  AnalyticsProvider,
  AuthProvider,
  NetworkClientProtocol,
  StorageProvider,
  WebSocketProvider,
} from 'syzygy-foundation-rn';

import type { CrashReporter } from '../crashreporting/CrashReporter';
import type { DeviceProvider } from '../deviceservices/DeviceProvider';
import { NodeDeviceProvider } from '../deviceservices/NodeDeviceProvider';
import type { FileProvider } from '../filemanagement/FileProvider';
import * as main from '../index';
import * as node from '../node';
import type { PushProvider } from '../pushnotifications/PushProvider';
import type { RemoteConfigProvider } from '../remoteconfig/RemoteConfigProvider';
import * as testing from '../testing';

const storage = new testing.InMemoryStorageProvider();
const auth: AuthProvider = new main.JWTAuthProvider({ storage });
const fetchClient: NetworkClientProtocol = new main.FetchNetworkClient();

const instances: [string, object, string[]][] = [
  ...(
    [
      new testing.InMemoryStorageProvider(),
      new main.SecureStorageProvider({
        read: async () => null,
        write: async () => undefined,
        delete: async () => undefined,
      }),
    ] as StorageProvider[]
  ).map((s): [string, object, string[]] => ['storage', s, ['get', 'set', 'remove', 'clear']]),
  ['auth', auth, ['subscribe', 'authenticate', 'refresh', 'signOut', 'canUseBiometric']],
  ['fetch client', fetchClient, ['execute', 'dispose']],
  [
    'auth client',
    new main.AuthenticatedNetworkClient(fetchClient, auth, []) as NetworkClientProtocol,
    ['execute', 'dispose'],
  ],
  ...(
    [
      new testing.ConsoleAnalyticsProvider(),
      new testing.InMemoryAnalyticsProvider(),
    ] as AnalyticsProvider[]
  ).map((a): [string, object, string[]] => ['analytics', a, ['track', 'identify', 'reset']]),
  ...(
    [new testing.ConsoleCrashReporter(), new testing.InMemoryCrashReporter()] as CrashReporter[]
  ).map((c): [string, object, string[]] => ['crash', c, ['reportCrash', 'leaveBreadcrumb']]),
  ...(
    [
      new main.DefaultDeviceProvider({ storage }),
      new NodeDeviceProvider({ storage }),
    ] as DeviceProvider[]
  ).map((d): [string, object, string[]] => ['device', d, ['platform', 'appVersion']]),
  ['file', new node.NodeFileProvider() as FileProvider, ['read', 'write', 'tempDir']],
  ...([new main.DefaultPushProvider(), new testing.InMemoryPushProvider()] as PushProvider[]).map(
    (p): [string, object, string[]] => ['push', p, ['requestPermission', 'unregister']],
  ),
  ...(
    [
      new testing.InMemoryRemoteConfigProvider(),
      new main.NetworkRemoteConfigProvider({ configUrl: 'u', network: fetchClient }),
    ] as RemoteConfigProvider[]
  ).map((r): [string, object, string[]] => ['config', r, ['fetch', 'getInt']]),
  ...(
    [
      new main.NativeWebSocketProvider(),
      new testing.InMemoryWebSocketProvider(),
    ] as WebSocketProvider[]
  ).map((w): [string, object, string[]] => ['websocket', w, ['connect', 'sendText', 'dispose']]),
];

it.each(instances)('%s implements its contract', (_name, instance, keys) => {
  keys.forEach((key) => expect(instance).toHaveProperty(key));
});

it('keeps test doubles and Node code out of the main entry', () => {
  const names = Object.keys(main);
  expect(names.filter((n) => /InMemory|Console|Mock|^Node/.test(n))).toEqual([]);
});
