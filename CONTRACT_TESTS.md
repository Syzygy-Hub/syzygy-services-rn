# Syzygy Services — Contract Tests Reference

Behaviour this repo's tests cover, by area. Only behaviour with a test is listed. Shared cross-platform
cases are in `Syzygy-Hub/.github` (`engineering/conformance/services.json`); their IDs appear in brackets.

| Area | Test file (`src/__tests__/`) | Covers |
|------|------------------------------|--------|
| Auth | `auth/AuthProvider.test.ts` | request format [refresh-form], kept refresh token [refresh-keeps-token], 400/401 [refresh-401], offline, 5xx and unreadable bodies [refresh-offline, refresh-503], single flight [refresh-single-flight], sign-out and authenticate during refresh [refresh-signout], refused redirects, restore, legacy migration, write failures, real server, biometrics, JWT [jwt-base64url] |
| HTTP | `networking/HttpRules.test.ts`, `NetworkClient.test.ts`, `RetryIntegration.test.ts` | retry rules [retry-*, http-422], Retry-After, error contents, empty bodies, timeouts, cancellation, log redaction; real local server |
| Authenticated client | `networking/AuthenticatedNetworkClient.test.ts` | host rules [authz-*], 401 handling, expired token, caller header, redirect with Node `fetch`, dispose |
| Secure storage | `persistence/SecureStorageProvider.test.ts` | round trip, `clear()` keeping the device ID, failures, memory fallback |
| Test storage | `persistence/StorageProvider.test.ts` | in-memory storage |
| WebSocket | `websocket/WebSocketProvider.test.ts` | real sockets: handshake failure, send/receive, disconnect [ws-disconnect], reconnect and give-up, single socket, headers, heartbeat, dispose |
| Remote config | `remoteconfig/RemoteConfigProvider.test.ts` | typed getters [config-types], defaults and removed keys, cache TTL, failed fetch |
| Push | `pushnotifications/PushProvider.test.ts` | parsing [push-apns, push-fcm], listeners, early tap [push-cold-tap], adapter, token persistence |
| Redaction | `redaction/Redaction.test.ts` | keys [redact-keys], URLs, strings that start with a URL, nested values, analytics, crash data, linear time |
| Online/offline | `connectivity/Connectivity.test.ts` | reported and polled states, listeners, interval, overlap, dispose, URL check |
| Clock | `Clock.test.ts` | injected `TimeProvider`: expiry, cache age, breadcrumbs, screen views, elapsed time |
| Entries | `Entries.test.ts`, `ContractCompliance.test.ts` | no Node imports in main and testing entries, no Hermes-missing globals, contracts |
| Other | `analytics/`, `crashreporting/`, `deviceservices/`, `filemanagement/` | per-class behaviour |

Not tested here: behaviour on a device or in Hermes, React Native's own `fetch` and `WebSocket`, and redirect
handling by native network stacks.
