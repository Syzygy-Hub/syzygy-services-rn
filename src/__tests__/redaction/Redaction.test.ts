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

it('redacts the added key names', () => {
  const names = (
    'passwd pwd passcode pin otp api_secret api-token authToken session_token bearerToken ' +
    'private_token privateKey secret_key secretAccessKey access_key csrfToken X-CSRF-Token ' +
    'X-Auth-Token device_token pushToken fcm_token code_verifier client_assertion assertion ' +
    'X-Goog-Api-Key subscription-key Ocp-Apim-Subscription-Key signature X-Amz-Signature ' +
    'X-Amz-Security-Token X-Amz-Credential card_number creditCard cvv cvc SSN'
  ).split(' ');
  expect(names.filter((name) => !isSensitiveKey(name))).toEqual([]);
  expect(['spinner', 'author', 'keyboard'].filter(isSensitiveKey)).toEqual([]);
});

it('redacts key and sig in URL parameters only', () => {
  expect(redactUrl('https://h.test/?key=1&S_IG=2&monkey=3#sig=4&Key=5')).toBe(
    'https://h.test/?key=<redacted>&S_IG=<redacted>&monkey=3#sig=<redacted>&Key=<redacted>',
  );
  expect(redactProperties({ key: 'a', sig: 'b' })).toEqual({ key: 'a', sig: 'b' });
  expect(redactHeaders({ key: 'a' })).toEqual({ key: 'a' });
});

it('keeps names without a value, and values holding = or ?', () => {
  expect(redactUrl('https://h.test/?a?token=x?y=z&flag&b==c;pwd=')).toBe(
    'https://h.test/?a?token=<redacted>&flag&b==c;pwd=<redacted>',
  );
});

const long = (unit: string): string => unit.repeat(Math.ceil(100_000 / unit.length));

it.each([
  ['a', long('a')],
  ['a?', long('a?')],
  ['?a', long('?a')],
  ['a://', long('a://')],
  ['@', long('@')],
  ['https:// and letters', `https://${long('a')}`],
  ['a query name with no value', `https://h.test/?${long('a')}`],
  ['a fragment with no value', `https://h.test/#${long('a')}`],
])('redacts 100,000 characters in under a second: %s', (_name, input) => {
  const start = performance.now();
  redactUrl(input);
  redactProperties({ url: input, text: `see ${input}` });
  redactHeaders({ [input]: input });
  expect(performance.now() - start).toBeLessThan(1000);
});
