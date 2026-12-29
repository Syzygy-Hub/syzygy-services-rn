import { createNetworkRequest } from 'syzygy-foundation-rn';

import { FetchNetworkClient } from '../../networking/NetworkClient';
import {
  isSensitiveKey,
  redactHeaders,
  redactProperties,
  redactUrl,
} from '../../redaction/Redaction';
import { InMemoryAnalyticsProvider } from '../../testing/AnalyticsProviders';
import { ConsoleCrashReporter, InMemoryCrashReporter } from '../../testing/CrashReporters';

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
    'https://<redacted>@h.test/a?Access%5FToken=<redacted>&page=2#<redacted>',
  );
  expect(redactUrl('https://h.test/@x')).toBe('https://h.test/@x');
  expect(redactUrl('/a?token=1&next=https://h.test/?otp=2')).toBe(
    '/a?token=<redacted>&next=https://h.test/?otp=<redacted>',
  );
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
    'https://h.test/?key=<redacted>&S_IG=<redacted>&monkey=3#<redacted>',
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

/** The pairs every platform tests, from the 3.5.7 specification. */
const PAIRS: [string, string][] = [
  ['https://user:pw@h.test/p', 'https://<redacted>@h.test/p'],
  ['https://a@b@h.test/', 'https://<redacted>@h.test/'],
  ['https://h.test/a@b?x=1', 'https://h.test/a@b?x=1'],
  ['https://h.test?email=a@b.com', 'https://h.test?email=<redacted>'],
  ['https://h.test/p?token=abc&page=2', 'https://h.test/p?token=<redacted>&page=2'],
  [
    'https://h.test/p?ids=1,2&key=k1&sig=s1',
    'https://h.test/p?ids=1,2&key=<redacted>&sig=<redacted>',
  ],
  ['https://h.test/p?a=1;token=x', 'https://h.test/p?a=1;token=<redacted>'],
  ['https://h.test/p?access%5Ftoken=x', 'https://h.test/p?access%5Ftoken=<redacted>'],
  ['https://h.test/p?q=a+b&flag', 'https://h.test/p?q=a+b&flag'],
  ['https://h.test/#/cb?token=x', 'https://h.test/#<redacted>'],
  ['https://h.test/#', 'https://h.test/#'],
  ['1https://h.test/?token=x', '1https://h.test/?token=<redacted>'],
];

/** Pairs for text that holds a URL among other words. */
const TEXT_PAIRS: [string, string][] = [
  [
    'Failed GET https://h.test/p?api_key=abc (500)',
    'Failed GET https://h.test/p?api_key=<redacted> (500)',
  ],
  ['"https://h.test/p?password=a,b}c" done', '"https://h.test/p?password=<redacted>" done'],
  [
    'from https://a.test/?otp=1 to wss://u@b.test/x',
    'from https://a.test/?otp=<redacted> to wss://<redacted>@b.test/x',
  ],
  ['no url: token=abc', 'no url: token=abc'],
];

it.each(TEXT_PAIRS)('redacts text %s', (input, output) => {
  expect(redactHeaders({ Referer: input })).toEqual({ Referer: output });
  expect(redactProperties({ a: [{ note: input }] })).toEqual({ a: [{ note: output }] });
  expect(redactProperties({ note: output })).toEqual({ note: output });
});

it.each([
  ['https://h.test/p?password=correct horse', 'https://h.test/p?password=<redacted>'],
  ['https://h.test/p?password=a"b c&page=2', 'https://h.test/p?password=<redacted>&page=2'],
  ['https://h.test/p?token=<redacted>', 'https://h.test/p?token=<redacted>'],
  ['https://user:correct horse@h.test/p', 'https://<redacted>@h.test/p'],
  ['/p?password=correct horse', '/p?password=<redacted>'],
  ['https://h.test/a b#access token', 'https://h.test/a b#<redacted>'],
])('redactUrl treats the whole string as one URL: %s', (input, output) => {
  expect(redactUrl(input)).toBe(output);
  expect(redactUrl(output)).toBe(output);
});

it.each(PAIRS)('redacts %s', (input, output) => {
  expect(redactUrl(input)).toBe(output);
  expect(redactHeaders({ Referer: input })).toEqual({ Referer: output });
  expect(redactProperties({ a: [{ note: input }] })).toEqual({ a: [{ note: output }] });
  // Redacting again changes nothing.
  expect(redactUrl(output)).toBe(output);
  expect(redactProperties({ note: output })).toEqual({ note: output });
});

const secret = 'at https://h.test/?token=abc now';
const safe = 'at https://h.test/?token=<redacted> now';

it('redacts crash messages, errors and breadcrumbs', () => {
  const crash = new InMemoryCrashReporter();
  crash.leaveBreadcrumb(secret, { where: secret });
  crash.setMetadata('page', secret);
  crash.reportCrash(secret);
  const error = new TypeError(secret);
  error.stack = `TypeError: ${secret}\n    at f (https://h.test/a.js?sig=1:2:3)`;
  crash.recordError(error);
  const plain = new Error('nothing to hide');
  crash.recordError(plain);

  expect(crash.crashes[0]).toMatchObject({
    message: safe,
    metadata: { page: safe },
    breadcrumbs: [{ message: safe, metadata: { where: safe } }],
  });
  const recorded = crash.errors[0].error;
  expect(recorded).toBeInstanceOf(TypeError);
  expect(recorded.message).toBe(safe);
  expect(recorded.stack).toBe(`TypeError: ${safe}\n    at f (https://h.test/a.js?sig=<redacted>`);
  expect(error.message).toBe(secret);
  expect(crash.errors[1].error).toBe(plain);
});

it('redacts what the console reporters print', () => {
  const printed: unknown[] = [];
  const spy = jest.spyOn(console, 'error').mockImplementation((...args) => void printed.push(args));
  const crash = new ConsoleCrashReporter();
  crash.reportCrash(secret);
  crash.recordError(new Error(secret));
  crash.leaveBreadcrumb(secret);
  spy.mockRestore();
  expect(JSON.stringify(printed)).not.toContain('abc');
  expect(printed).toHaveLength(3);
});

it('redacts event names, screen names and traits', () => {
  const analytics = new InMemoryAnalyticsProvider();
  analytics.trackScreen(secret, { from: secret });
  analytics.identify('u', { home: secret });
  expect(analytics.screenViews).toEqual([safe]);
  expect(analytics.events[0].properties).toMatchObject({ screenName: safe, from: safe });
});

it('redacts the URL and error message the network client logs', async () => {
  const logged: string[] = [];
  const log = (message: string, ...rest: unknown[]): void => {
    logged.push(message, JSON.stringify(rest), String((rest[0] as Error | undefined)?.message));
  };
  const client = new FetchNetworkClient({
    maxRetries: 0,
    logger: { debug: log, error: log } as never,
    fetch: async () => {
      throw new Error('down');
    },
  });
  await expect(
    client.execute(
      createNetworkRequest({
        url: "https://h.test/p?password=it's a secret#frag",
        method: 'GET',
        headers: {},
      }),
    ),
  ).rejects.toThrow('Network request failed');
  expect(logged.join()).toContain('https://h.test/p?password=<redacted>#<redacted>');
  expect(logged.join()).not.toMatch(/secret|frag/);
});

it.each([
  ['many URLs', long('a://b ')],
  ['many separators', long('1://')],
  ['many parameters', `https://h.test/?${long('a=1;')}`],
  ['many markers', `a://${long('<redacted>')}`],
])('stays linear: %s', (_name, input) => {
  const start = performance.now();
  redactUrl(input);
  redactProperties({ text: input });
  expect(performance.now() - start).toBeLessThan(1000);
});
