# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [3.5.7] - 2026-12-31

### Added
- `ReportedConnectivityProvider`, `PollingConnectivityProvider` and `urlConnectivityCheck`: Foundation `ConnectivityProvider`s without native code
- A Foundation `TimeProvider` can be passed to `JWTAuthProvider`, `AuthenticatedNetworkClient`, `FetchNetworkClient`, `NetworkRemoteConfigProvider` and the in-memory analytics, crash and remote config doubles
- More sensitive names are redacted, and `key` and `sig` in URL query parameters
- URLs are redacted inside ordinary text, header values, crash and breadcrumb messages, and error messages and stacks
- A logged string that starts with a URL is first redacted as one URL, so a hidden value holding a space is hidden whole; so is an error message that starts with a URL inside a stack trace

### Changed
- Requires Foundation 3.5.7.
- Minimum Node.js raised to 22.13.
- A non-empty URL fragment is now redacted whole
- `PollingConnectivityProvider` waits the interval after a check ends, and `refresh()` restarts the wait
- `urlConnectivityCheck` asks for redirects not to be followed; a 3xx status counts as online
- Documentation of the limits of the biometric check

### Fixed
- Redacting a URL no longer takes quadratic time on a long parameter name
- `refresh()` overtaken by `authenticate()` returns only after the newer token has been written
- A sign-in while a rejected refresh is removing the old token now gets the new token instead of `refreshFailed`

## [3.5.0] - 2026-12-25

Requires `syzygy-foundation-rn` ^3.5.0. Contains breaking changes.

### Added
- `AuthenticatedNetworkClient` and `isHostAllowed`
- `SecureStorageProvider` over an app-supplied `SecureStoreAdapter`
- `TokenRefreshConfig`; `JWTAuthProvider.flush()`; `legacyStorage` option
- `BiometricAuthenticator`
- `DefaultDeviceProvider`, `DefaultPushProvider`, `PushAdapter`, `parseNotificationPayload`
- Redaction helpers: `redactHeaders`, `redactUrl`, `redactProperties`
- `RemoteConfigProvider.getInt`
- Optional `StorageProvider` on `DefaultPushProvider` to persist the device token
- WebSocket handshake headers, app-level heartbeat, connect timeout
- `fetch` option on `FetchNetworkClient`
- Entry points `syzygy-services-rn/testing` and `syzygy-services-rn/node`

### Fixed
- Refresh: non-2xx is never treated as success; network and server failures no longer sign the user out; sign-out during a refresh is no longer undone; concurrent refreshes share one request
- Per-request timeout now covers reading the body; `dispose()` cancels in-flight requests
- Stale sockets after reconnect or repeated `connect()`
- No reliance on `TextDecoder` or `atob`, which Hermes may lack

### Changed (breaking) and how to migrate
| Change | Migration |
|--------|-----------|
| Main entry has no in-memory or console classes | Import them from `syzygy-services-rn/testing` |
| `NodeFileProvider`, `joinPath`, `NodeDeviceProvider` moved | Import from `syzygy-services-rn/node`; in React Native use `DefaultDeviceProvider` |
| `FileProvider` uses `Uint8Array`, not `Buffer` | Convert with `Buffer.from(bytes)` if needed |
| `appVersion` is no longer read from `package.json`; `osVersion` is supplied | Pass `appVersion` and `osVersion` |
| `refreshUrl` replaced by `refresh: { endpoint }`; request is now OAuth form `refresh_token` and the response uses `access_token`, `refresh_token`, `expires_in` | Set `refresh`; use `encoding: 'json'` for a JSON body |
| `network` is optional and must not be an `AuthenticatedNetworkClient` | Pass a plain client or nothing |
| `storage` is optional and defaults to secure storage | Keep passing your storage, or pass `secureStore` and `legacyStorage` |
| Session is restored by the constructor | `restore()` can still be awaited |
| Retries only for idempotent requests and 408, 429, 500, 502, 503, 504 | Add `Idempotency-Key` to retry a POST or PATCH |
| All non-2xx responses throw; codes `client_error_<n>`, `server_error_<n>` replace `server_error`; message `HTTP <status>` | Check `error.statusCode` or `error.code` |
| `WebSocketProvider` is Foundation's: `send` is now `sendText`; `onBinaryMessage` removed | `onMessage` delivers binary frames as `Uint8Array` |
| Reconnect attempts default to 3; `connect()` rejects on a failed handshake without retrying | Set `maxReconnectAttempts` |
| `PushProvider.unregisterToken` is `unregister`; `simulateNotification` is testing only | Call `handleNotification(raw)` |
| `NotificationPayload.title` / `body` optional; `data` is `Record<string, string>` | Stringify non-string values |
| Remote config must be a JSON object; a JSON `null` value falls back to the default | None |
| A 3xx that is not followed has code `redirect_<status>`; token refresh does not follow redirects | Use a refresh endpoint that does not redirect |
| Analytics properties use Foundation `AnalyticsProperties`; sensitive values are redacted | Use string, number, boolean, list or object values |

---

## [3.0.0] - 2026-10-06

### Changed
- CI migrated from inline workflow to Syzygy-Hub reusable workflow (`rn-ci.yml`)
- Foundation dependency constraint updated to `>=3.0.0`

### Fixed
- Biometric TODO comments re-tagged to `TODO(Foundation-future)`

---

## [1.2.0] - 2026-09-19

### Fixed
- `DeviceProvider`: concurrent `getDeviceId()` calls now share one UUID generation via single-flight Promise memoization

### Changed
- npm publish gated behind lint + typecheck + test in release.yml
- `StorageProvider.set(value, key)` argument order documented — Foundation v1.2.0 TODO noted
- Canonical backoff policy: 500ms base, 2.0× multiplier, full jitter, 8 000ms cap, max 3 retries
- Foundation dependency updated to ^1.2.0

## [1.1.0] - 2026-09-13

### Added

- DeviceServices: `NodeDeviceProvider` now uses storage key `"syzygy.device.uuid"` (was `"syzygy.device.id"`) — UUID is generated once and persisted via `StorageProvider`, never regenerated if already stored
- Persistence: `InMemoryStorageProvider.get()` now throws `TypeError` with a descriptive message (key name, stored type, requested type) when the stored value's type does not match the key's declared type; type detection uses `defaultValue` as a runtime type hint
- Networking: `FetchNetworkClient` accepts an optional `logger?: LoggerProtocol` — logs outgoing request (method, URL, safe headers, body size), successful response (status, elapsed ms, body size), and errors; `undefined` logger incurs zero overhead
- Analytics: `ConsoleAnalyticsProvider` and `InMemoryAnalyticsProvider` now inject `sessionId` into every tracked event's `properties`; session ID resets on `reset()`
- CrashReporting: `CrashReporter` interface and all implementations gain `leaveBreadcrumb(message, metadata?)` and `clearBreadcrumbs()`; `InMemoryCrashReporter` stores up to 20 breadcrumbs in a circular buffer and includes a snapshot in every `CrashRecord`
- WebSocket: `onBinaryMessage(handler)` callback on `WebSocketProvider` interface and `InMemoryWebSocketProvider`, returning `Uint8Array` frames — aligns with Android `binaryMessages: Flow<ByteArray>` contract
- WebSocket: `simulateBinaryMessage(data)` helper on `InMemoryWebSocketProvider` for test-time binary frame injection
- WebSocket: binary stream tests covering `onBinaryMessage` delivery, unsubscribe, multi-handler fan-out, empty frames, and mixed text+binary ordering (Android parity)
- Networking: injectable `backoffClock: BackoffClock` option on `FetchNetworkClient` so retry back-off timing is deterministic in tests without global `setTimeout` stubbing — mirrors Android injectable-clock pattern
- Networking: deterministic retry backoff tests using injectable `backoffClock` (exact delay values, partial recovery, no-sleep on first attempt, no-sleep on 4xx)
- Networking retry integration tests with injectable `backoffClock`/timer
- Auth: real token-refresh flow wired to NetworkClient with auto-refresh on expired JWT
- RemoteConfig: cache TTL (cacheTtlSeconds, default 3600) for NetworkRemoteConfigProvider
- WebSocket binary send tests (ArrayBuffer, binary receive callback, mixed text+binary)
- PushNotifications: JSDoc FCM/APNs integration guide and NotificationPayload factory helpers
- PushNotifications: README section with FCM/APNs integration steps and factory helper examples
- Contract compliance tests verifying every service implements its Foundation protocol
- Networking: `FetchNetworkClient.dispose()` — marks the client as disposed; subsequent `execute()` calls throw `NetworkError` (code `unknown`); calling `dispose()` multiple times is a safe no-op
- WebSocket: `dispose(): void` added to `WebSocketProvider` interface, `NativeWebSocketProvider`, and `InMemoryWebSocketProvider` — closes the connection, clears all registered handlers, and prevents further `connect()` / `send()` / `sendBinary()` calls (each throws `WebSocketError`); calling `dispose()` multiple times is a safe no-op
- Added `canUseBiometric()` and `authenticateWithBiometric(reason)` stub methods to `JWTAuthProvider` — returns `false`/`AuthState.Unauthenticated` with doc comments explaining real platform wiring (react-native-biometrics)
- Added `CONTRACT_TESTS.md` — canonical set of behaviour assertions every Services implementation must satisfy, organised by module

### Changed

- SleepFn renamed to BackoffClock for cross-platform naming consistency

### Fixed

- README version badge corrected to 1.1.0
- README banner updated to match cross-repo standard

## [1.0.0] - 2026-09-12

### Added

- NetworkClient interface and fetch-backed HTTP client
- StorageProvider interface and AsyncStorage-backed key-value persistence stub
- AuthProvider interface and JWT token storage and refresh stub
- FileProvider interface and RNFS-backed file I/O stub
- PushProvider interface and push token registration stub
- DeviceProvider interface and react-native device info stub
- RemoteConfigProvider interface and in-memory remote config store
- AnalyticsProvider interface and console analytics event logging stub
- CrashReporter interface and console crash logging stub
- WebSocketProvider interface and native WebSocket implementation stub

[Unreleased]: https://github.com/Syzygy-Hub/syzygy-services-rn/compare/3.5.7...HEAD
[3.5.7]: https://github.com/Syzygy-Hub/syzygy-services-rn/compare/3.5.0...3.5.7
[3.5.0]: https://github.com/Syzygy-Hub/syzygy-services-rn/compare/3.0.0...3.5.0
[3.0.0]: https://github.com/Syzygy-Hub/syzygy-services-rn/compare/1.2.0...3.0.0
[1.2.0]: https://github.com/Syzygy-Hub/syzygy-services-rn/compare/1.1.0...1.2.0
[1.1.0]: https://github.com/Syzygy-Hub/syzygy-services-rn/compare/1.0.0...1.1.0
[1.0.0]: https://github.com/Syzygy-Hub/syzygy-services-rn/releases/tag/1.0.0
