import {
  isSensitiveKey,
  redactHeaders,
  redactProperties,
  redactUrl,
} from '../../redaction/Redaction';
import { InMemoryAnalyticsProvider } from '../../testing/AnalyticsProviders';
import { InMemoryCrashReporter } from '../../testing/CrashReporters';

it('matches keys ignoring case, - and _ (redact-keys)', () => {
  expect(
    ['Authorization', 'X-API-Key', 'access_token', 'refreshToken', 'page'].map(isSensitiveKey),
  ).toEqual([true, true, true, true, false]);
  expect(redactHeaders({ 'Set-Cookie': 'a', Accept: 'b' })).toEqual({
    'Set-Cookie': '<redacted>',
    Accept: 'b',
  });
});

it('redacts query, fragment and user info', () => {
  expect(redactUrl('https://u:p@h.test/a?Access%5FToken=1&page=2#id_token=3&x=4')).toBe(
    'https://<redacted>@h.test/a?Access%5FToken=<redacted>&page=2#id_token=<redacted>&x=4',
  );
  expect(redactUrl('https://h.test/@x')).toBe('https://h.test/@x');
  expect(redactUrl('https://h.test/#/cb?token=1')).toBe('https://h.test/#/cb?token=<redacted>');
});

it('redacts nested properties, including URLs, without changing the input', () => {
  const input = { a: [{ email: 'e' }], u: 'https://h.test?secret=s', traits: { x: 1 }, n: 1 };
  expect(redactProperties(input)).toEqual({
    a: [{ email: '<redacted>' }],
    u: 'https://h.test?secret=<redacted>',
    traits: '<redacted>',
    n: 1,
  });
  expect(input.a[0].email).toBe('e');
});

it('applies to analytics events, crash metadata and breadcrumbs', () => {
  const analytics = new InMemoryAnalyticsProvider();
  analytics.track({
    name: 'e',
    properties: { user: { password: 'p' } },
    timestamp: { millisecondsSinceEpoch: 0 } as never,
  });
  expect(analytics.events[0].properties.user).toEqual({ password: '<redacted>' });
  const crash = new InMemoryCrashReporter();
  crash.setMetadata('api_key', 'k');
  crash.leaveBreadcrumb('b', { token: 't' });
  crash.reportCrash('c', { uid: '1' });
  expect(crash.crashes[0].metadata).toEqual({ api_key: '<redacted>', uid: '<redacted>' });
  expect(crash.crashes[0].breadcrumbs[0].metadata).toEqual({ token: '<redacted>' });
});
