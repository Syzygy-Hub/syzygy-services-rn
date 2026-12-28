[![React Native](https://img.shields.io/badge/React%20Native-TypeScript-61DAFB?style=flat)](https://reactnative.dev) [![TypeScript](https://img.shields.io/badge/TypeScript-5.0%2B-3178C6?logo=typescript&logoColor=white&style=flat)](https://www.typescriptlang.org) [![CI](https://img.shields.io/github/actions/workflow/status/Syzygy-Hub/syzygy-services-rn/ci.yml?label=ci&style=flat)](https://github.com/Syzygy-Hub/syzygy-services-rn/actions/workflows/ci.yml) [![Version](https://img.shields.io/badge/version-3.5.7-D85A30?style=flat)](https://github.com/Syzygy-Hub/syzygy-services-rn/releases) [![License](https://img.shields.io/badge/License-MIT-green?style=flat)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Syzygy-Hub/.github/main/brand/assets/banners/syzygy-banner-dark-1200.png">
  <img src="https://raw.githubusercontent.com/Syzygy-Hub/.github/main/brand/assets/banners/syzygy-banner-light-1200.png" alt="Syzygy" width="600">
</picture>

# syzygy-services-rn

Concrete I/O service implementations for the Syzygy React Native ecosystem — networking, persistence, auth, file management, push notifications, device services, remote config, analytics, crash reporting, WebSocket, and online/offline detection.

## Entry points

| Import | Contents |
|--------|----------|
| `syzygy-services-rn` | Production code. Imports no Node built-ins. |
| `syzygy-services-rn/testing` | In-memory and console implementations. |
| `syzygy-services-rn/node` | `NodeFileProvider`, `NodeDeviceProvider`. Node.js only. |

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

## Installation

```sh
npm install syzygy-services-rn syzygy-foundation-rn
```

## Requirements

- React Native 0.73+
- TypeScript 5.0+
- Node 20+ for development
- `syzygy-foundation-rn` ^3.5.0

## Secure storage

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

## Authentication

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
end the session; other failures keep the stored token.

If an earlier version of your app kept tokens in its own `StorageProvider`, pass it as `legacyStorage` to
move the session into secure storage.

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

**Limits:** biometrics here are a yes/no check inside the app. It does not encrypt or bind the stored token,
and a rooted, jailbroken or modified app can bypass it, so the server must verify anything sensitive. Which
biometrics count is decided by your adapter.

## Networking

Every non-2xx response throws a `NetworkError` with `statusCode`, `headers`, `body` and the message
`HTTP <status>`. GET, HEAD, PUT, DELETE and requests with an `Idempotency-Key` header are retried (up to 3
times) on transport errors, timeouts and 408, 429, 500, 502, 503, 504. `timeoutSeconds` covers each attempt
including the body.

### Your own HTTP client and certificate pinning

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

## Online/offline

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
  30_000, // milliseconds; at least 1000
);
void connectivity.refresh(); // check now
connectivity.dispose(); // stops polling
```

## WebSocket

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

## Push notifications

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

**APNs:** enable the Push Notifications capability, request permission and the device token natively (for
example with `@react-native-community/push-notification-ios`), and pass the notification's `userInfo` to
`handleNotification` / `handleNotificationTap`.

**FCM:** add a messaging library of your choice (Services does not depend on Firebase). Implement the adapter
with its permission and token calls, forward foreground messages to `handleNotification`, and forward
opened and initial (cold start) notifications to `handleNotificationTap`. On Android 13+, your app declares
and requests `POST_NOTIFICATIONS`.

## Redaction, IDs and logging

`redactHeaders`, `redactUrl` and `redactProperties` share one list of sensitive names (`SENSITIVE_KEYS`);
in URL query parameters `key` and `sig` are redacted too. In every URL, also one inside ordinary text, the
user info, a non-empty fragment (whole) and sensitive query values are hidden. This covers logged headers,
properties, traits, crash and breadcrumb messages, and error messages and stacks. The network logger
redacts URLs and never logs bodies or header values. `ConsoleAnalyticsProvider` logs only when `__DEV__`.

Classes that read the time accept a Foundation `TimeProvider` (default: the system clock).

Session and device IDs come from Foundation's `SyzygyID`. React Native has no global `crypto`, so add a
polyfill such as `react-native-get-random-values` for secure randomness.

## Device

```ts
import { DefaultDeviceProvider, SecureStorageProvider } from 'syzygy-services-rn';

const device = new DefaultDeviceProvider({
  storage: new SecureStorageProvider(), // pass your adapter so the ID survives restarts
  appVersion: '1.4.0',
  osVersion: '18.2',
});
```

## License

MIT. Copyright (c) 2026 [Ayush Kumar Sethi](https://github.com/aks5686).
