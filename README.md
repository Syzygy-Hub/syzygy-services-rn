[![React Native](https://img.shields.io/badge/React%20Native-TypeScript-61DAFB?style=flat)](https://reactnative.dev) [![TypeScript](https://img.shields.io/badge/TypeScript-5.0%2B-3178C6?logo=typescript&logoColor=white&style=flat)](https://www.typescriptlang.org) [![CI](https://img.shields.io/github/actions/workflow/status/Syzygy-Hub/syzygy-services-rn/ci.yml?label=ci&style=flat)](https://github.com/Syzygy-Hub/syzygy-services-rn/actions/workflows/ci.yml) [![Version](https://img.shields.io/badge/version-3.5.7-D85A30?style=flat)](https://github.com/Syzygy-Hub/syzygy-services-rn/releases) [![License](https://img.shields.io/badge/License-MIT-green?style=flat)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Syzygy-Hub/.github/main/brand/assets/banners/syzygy-banner-dark-1200.png">
  <img src="https://raw.githubusercontent.com/Syzygy-Hub/.github/main/brand/assets/banners/syzygy-banner-light-1200.png" alt="Syzygy" width="600">
</picture>

# syzygy-services-rn

Concrete I/O service implementations for the Syzygy React Native ecosystem — networking, persistence, auth, file management, push notifications, device services, remote config, analytics, crash reporting, WebSocket, and online/offline detection.

## About

syzygy-services-rn is the I/O layer for Syzygy React Native apps: the concrete implementations of Foundation's contracts for networking, storage, authentication, connectivity and WebSockets, plus files, push notifications, device information and remote config. It depends on Foundation only, never on Core. Every service sits behind an interface, so you can swap it in tests or production.

### Ecosystem

Part of the Syzygy cross-platform mobile ecosystem. See the [ecosystem architecture](https://github.com/Syzygy-Hub/.github/blob/main/engineering/architecture/syzygy-ecosystem.md).

## Platforms

| Platform | Min Version | Package Manager | Status |
|---|---|---|---|
| React Native | 0.73+ | npm | ✅ Supported |

## Requirements

- React Native 0.73+
- TypeScript 5.0+
- Node 22.13+ for development
- `syzygy-foundation-rn` ^3.5.7

## Installation

```sh
npm install syzygy-services-rn syzygy-foundation-rn
```

## Architecture

**Module structure:**

- `index.ts` — production code; a folder per module
- `testing.ts` — test doubles
- `node.ts` — Node.js file and device providers

**Depends on:** syzygy-foundation-rn

**Used by:** apps, such as syzygy-base-rn

## Modules

| Area | Contract | Implementation |
|------|----------|----------------|
| Networking | `NetworkClientProtocol` | `FetchNetworkClient`, `AuthenticatedNetworkClient` |
| Auth | `AuthProvider` | `JWTAuthProvider` |
| Secure storage | `StorageProvider` | `SecureStorageProvider` |
| WebSocket | `WebSocketProvider` | `NativeWebSocketProvider` |
| Remote config | `RemoteConfigProvider` | `NetworkRemoteConfigProvider` |
| Push | `PushProvider` | `DefaultPushProvider` |
| Device | `DeviceProvider` | `DefaultDeviceProvider` |
| Files | `FileProvider` | yours, or `NodeFileProvider` |
| Analytics, crash reporting | `ExtendedAnalyticsProvider`, `CrashReporter` | yours |
| Online/offline | `ConnectivityProvider` | `ReportedConnectivityProvider`, `PollingConnectivityProvider` |

### Redaction

Secrets are hidden as `<redacted>` in logged headers and URLs, URLs inside text and error messages, event and screen names, analytics properties and traits, crash metadata and breadcrumbs, by key name (ignoring case, `-` and `_`): passwords, tokens, API keys, cookies, signatures, card and similar fields. In a URL, the userinfo and a non-empty fragment (whole) are hidden, and in query parameters `key` and `sig` are hidden too. Inside text a URL ends at white space, a quote or an angle bracket. A logged string that starts with a URL (white space before it is ignored) is first redacted as one URL, so `?password=correct horse` is hidden whole, and text after a hidden value may be hidden with it; the message in error text such as `TypeError: https://...` is treated the same way. An existing `<redacted>` is left as it is.

### Clocks

Whatever Services reads the time for (token expiry, remote config age, crash and breadcrumb timestamps, log timing, in-memory doubles) accepts a Foundation `TimeProvider`, for tests and demos; the system clock is the default. Retry back-off is unaffected.

## Usage

### Sign-in and token refresh

```ts
import {
  AuthenticatedNetworkClient,
  FetchNetworkClient,
  JWTAuthProvider,
} from 'syzygy-services-rn';
import { createNetworkRequest, createSyzygyTimestamp } from 'syzygy-foundation-rn';
import type { SecureStoreAdapter } from 'syzygy-services-rn';

declare const secureStore: SecureStoreAdapter;

async function main(): Promise<void> {
  const auth = new JWTAuthProvider({
    secureStore,
    refresh: { endpoint: 'https://auth.example.com/oauth/token', clientId: 'my-app' },
  });
  await auth.restore();

  auth.authenticate({
    accessToken: 'from-your-sign-in',
    refreshToken: 'from-your-sign-in',
    expiresAt: createSyzygyTimestamp(Date.now() + 3600_000),
  });
  await auth.flush(); // optional: wait for the token to be stored

  const api = new AuthenticatedNetworkClient(new FetchNetworkClient(), auth, [
    'api.example.com',
    '*.files.example.com', // subdomains only
  ]);
  await api.execute(
    createNetworkRequest({ url: 'https://api.example.com/me', method: 'GET', headers: {} }),
  );
}
```

`refresh()` sends `grant_type=refresh_token` as a form (or JSON with `encoding: 'json'`). HTTP 400 and 401
end the session; other failures keep the stored token. Calls made while a refresh is running share one request. A sign-in or sign-out during it wins: only the calls that joined before the new sign-in get the newer token or `cancelled`. A `refresh()` made after a new sign-in starts its own refresh and does not join the old one. `refresh()` returns after the new token is stored or the rejected one removed.

If an earlier version of your app kept tokens in its own `StorageProvider`, pass it as `legacyStorage` to
move the session into secure storage.

### HTTP

Every non-2xx response throws a `NetworkError` with `statusCode`, `headers`, `body` and the message
`HTTP <status>`. GET, HEAD, PUT, DELETE and requests with an `Idempotency-Key` header are retried (up to 3
times) on transport errors, timeouts and 408, 429, 500, 502, 503, 504. `timeoutSeconds` covers each attempt
including the body.

A redirect is followed by the platform; see Platform Notes for which headers it keeps.

### Certificate pinning

`FetchNetworkClient` accepts a `fetch` function. React Native's `fetch` cannot pin certificates from
JavaScript: pin natively (Android `network_security_config` or an OkHttp `CertificatePinner`; iOS TrustKit or
a `URLSession` delegate), or wrap a pinning library such as
[`react-native-ssl-pinning`](https://github.com/MaxToyberman/react-native-ssl-pinning):

```ts
import { fetch as pinnedFetch } from 'react-native-ssl-pinning';
import { FetchNetworkClient, utf8Decode, utf8Encode } from 'syzygy-services-rn';

const client = new FetchNetworkClient({
  fetch: async (url, init) => {
    const response = await pinnedFetch(url, {
      method: init.method as 'GET',
      headers: init.headers,
      body: init.body && utf8Decode(new Uint8Array(init.body)), // text bodies only
      sslPinning: { certs: ['my-cert'] },
    });
    return {
      status: response.status,
      headers: {
        forEach: (cb) => Object.entries(response.headers).forEach(([k, v]) => cb(String(v), k)),
      },
      arrayBuffer: async () => utf8Encode(await response.text()).buffer as ArrayBuffer,
    };
  },
});
```

### Secure storage

Services has no native code. Give it a `SecureStoreAdapter` over a keychain library. For example, with
[`react-native-keychain`](https://github.com/oblador/react-native-keychain) (not a dependency of this package):

```ts
import * as Keychain from 'react-native-keychain';
import type { SecureStoreAdapter } from 'syzygy-services-rn';

export const secureStore: SecureStoreAdapter = {
  async read(key) {
    const item = await Keychain.getGenericPassword({ service: key });
    return item ? item.password : null;
  },
  async write(key, value) {
    await Keychain.setGenericPassword(key, value, {
      service: key,
      accessible: Keychain.ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
  },
  async delete(key) {
    await Keychain.resetGenericPassword({ service: key });
  },
};
```

Without an adapter, values are kept **in memory only** and a warning is logged. `clear()` removes only the
keys written through `SecureStorageProvider`, and keeps the device ID (`syzygy.device.uuid`).

### Biometrics

```ts
import ReactNativeBiometrics from 'react-native-biometrics';
import { JWTAuthProvider } from 'syzygy-services-rn';
import type { BiometricAuthenticator } from 'syzygy-services-rn';

async function createAuth(): Promise<JWTAuthProvider> {
  const biometrics = new ReactNativeBiometrics();
  const { available } = await biometrics.isSensorAvailable();

  const biometric: BiometricAuthenticator = {
    isAvailable: () => available,
    authenticate: async (reason) =>
      (await biometrics.simplePrompt({ promptMessage: reason })).success,
  };
  return new JWTAuthProvider({ biometric });
}
```

On iOS add `NSFaceIDUsageDescription` to `Info.plist`.

**Limits:**

- It is a yes/no check inside the app.
- It does not encrypt or bind the stored token.
- A rooted, jailbroken or modified app can bypass it.
- The server must verify anything sensitive.
- Which biometrics count is decided by your adapter.

### Online or offline

Services has no native detector. Report what your own detector says:

```ts
import { ReportedConnectivityProvider } from 'syzygy-services-rn';

const connectivity = new ReportedConnectivityProvider();
connectivity.subscribe((state) => console.log(state)); // 'unknown' at once, then each change
connectivity.report('disconnected');
```

Or poll a URL you control (there is no default):

```ts
import { PollingConnectivityProvider, urlConnectivityCheck } from 'syzygy-services-rn';

const connectivity = new PollingConnectivityProvider(
  urlConnectivityCheck('https://api.example.com/health'), // HEAD, 5 s timeout
  30_000, // milliseconds after a check ends; at least 1000
);
void connectivity.refresh(); // check now, and restart the wait
connectivity.dispose(); // stops polling
```

Any HTTP status counts as online, 3xx included. The check asks for redirects not to be followed; React
Native's `fetch` follows them anyway.

### WebSocket

```ts
import { NativeWebSocketProvider } from 'syzygy-services-rn';

async function main(): Promise<void> {
  const socket = new NativeWebSocketProvider({
    headers: async () => ({ Authorization: 'Bearer token' }), // asked on every attempt
    heartbeatMessage: 'ping', // off unless set
  });
  socket.onMessage((message) => console.log(message));
  await socket.connect('wss://live.example.com'); // rejects if the handshake fails
  await socket.sendText('hello');
  socket.disconnect(); // handlers stay; dispose() releases them
}
```

An unexpected drop is retried 3 times. JavaScript `WebSocket` has no protocol ping, so the only heartbeat is
the text message you configure. Handshake headers use React Native's `WebSocket` options; browsers ignore them.

### Push notifications

Services handles routing; your app connects the push service.

```ts
import { DefaultPushProvider } from 'syzygy-services-rn';

declare function askPermission(): Promise<boolean>;
declare function fetchDeviceToken(): Promise<string>;
declare function navigate(route: string): void;

const push = new DefaultPushProvider({
  requestPermission: askPermission,
  getToken: fetchDeviceToken,
});

push.onTokenChange((token) => console.log(token)); // send it to your server
push.onNotificationTap((payload) => {
  if (payload.route) navigate(payload.route);
});
```

Pass a `StorageProvider` as the second argument to keep the device token across launches; `unregister()`
removes it.

`handleNotification(raw)` and `handleNotificationTap(raw)` accept APNs, FCM or flat payloads. A tap made before
a listener exists is kept for the first one.

### Device and remote config

```ts
import { DefaultDeviceProvider, SecureStorageProvider } from 'syzygy-services-rn';

const device = new DefaultDeviceProvider({
  storage: new SecureStorageProvider(), // pass your adapter so the ID survives restarts
  appVersion: '1.4.0',
  osVersion: '18.2',
});
```

```ts
import { FetchNetworkClient, NetworkRemoteConfigProvider } from 'syzygy-services-rn';

const config = new NetworkRemoteConfigProvider({
  configUrl: 'https://api.example.com/config',
  network: new FetchNetworkClient(),
  defaults: { max_items: 20 },
});

async function loadConfig(): Promise<number | undefined> {
  await config.fetch(); // rejects on failure and keeps the previous values
  return config.getInt('max_items'); // whole numbers only
}
```

### Testing

`syzygy-services-rn/testing` has in-memory storage, WebSocket, remote config, push, analytics and crash reporting doubles, and `ConsoleAnalyticsProvider`, which logs only when `__DEV__`. What the doubles record is redacted.

```ts
import { InMemoryRemoteConfigProvider } from 'syzygy-services-rn/testing';

const config = new InMemoryRemoteConfigProvider({ max_items: 10 });
```

## Platform Notes

- No native code: the app connects the keychain, biometric and push libraries
- Session and device IDs come from Foundation's `SyzygyID`. React Native has no global `crypto`, so add a
polyfill such as `react-native-get-random-values` for secure randomness.
- `redactHeaders`, `redactUrl` and `redactProperties` are public and share `SENSITIVE_KEYS`. `redactUrl` treats its whole argument as one URL, so `?password=correct horse` is hidden whole. The network logger never logs bodies or header values

### Entry points

| Import | Contents |
|--------|----------|
| `syzygy-services-rn` | Production code. Imports no Node built-ins. |
| `syzygy-services-rn/testing` | In-memory and console implementations. |
| `syzygy-services-rn/node` | `NodeFileProvider`, `NodeDeviceProvider`. Node.js only. |

### Redirects

Token refresh never follows a redirect: the request is sent with `redirect: 'manual'`, and a response that was
redirected anyway keeps the stored token and throws. **React Native cannot enforce this**: its `fetch` follows
redirects natively, so the POST, including the refresh token on a 307 or 308, may already have reached the new
address before the response is rejected. Use an endpoint that does not redirect, or pass a `network` whose
`fetch` blocks redirects natively.

The token is added only to https requests for allowed hosts, but redirects are followed by the platform, not
by this library. Spec-compliant `fetch` (Node, browsers) removes `Authorization` on a cross-origin redirect.
React Native ignores `fetch`'s `redirect` option: Android (OkHttp) removes the header when the redirect
changes scheme, host or port; on iOS, check your React Native version's behaviour. If allowed hosts can
redirect elsewhere, pass a `fetch` that blocks redirects.

Other sensitive headers you set yourself (`Cookie`, `X-Api-Key` and the rest of `SENSITIVE_KEYS`) cannot be
dropped by this library on a redirect, because the platform follows it: assume they are sent to the new address
unless your `fetch` removes them or blocks redirects.

### Push setup

**APNs:** enable the Push Notifications capability, request permission and the device token natively (for
example with `@react-native-community/push-notification-ios`), and pass the notification's `userInfo` to
`handleNotification` / `handleNotificationTap`.

**FCM:** add a messaging library of your choice (Services does not depend on Firebase). Implement the adapter
with its permission and token calls, forward foreground messages to `handleNotification`, and forward
opened and initial (cold start) notifications to `handleNotificationTap`. On Android 13+, your app declares
and requests `POST_NOTIFICATIONS`.

## Contributing

Contributions are welcome. Please follow the [Syzygy engineering standards](https://github.com/Syzygy-Hub/.github/tree/main/engineering/standards) when submitting pull requests.

## Releases

Releases follow a tag-based flow:

1. Create a `release/X.X.X` branch
2. Bump the version in `syzygy.yml`, `package.json`, `package-lock.json` and the README badge, and update `CHANGELOG.md`
3. Open a PR to `main` and wait for CI to pass
4. Merge the PR
5. Push the tag: `git tag X.X.X` and `git push origin X.X.X`
6. CI validates the tag, publishes to npm and creates the GitHub Release.

See the [Syzygy Release Standard](https://github.com/Syzygy-Hub/.github/blob/main/engineering/standards/release-standard.md).

## License

MIT, [Ayush Kumar Sethi](https://github.com/aks5686). See [LICENSE](LICENSE).
