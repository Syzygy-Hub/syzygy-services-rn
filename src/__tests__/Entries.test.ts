/** The main entry must run in React Native: no Node built-ins, no missing globals. */
import { readFileSync } from 'fs';
import { dirname, resolve } from 'path';

import { utf8Decode, utf8Encode } from '../internal/encoding';

/** Every module reachable from `entry`, with its non-relative imports. */
function externalImports(entry: string): Set<string> {
  const seen = new Set<string>();
  const external = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const [, spec] of source.matchAll(/(?:from\s+|require\(|import\()\s*'([^']+)'/g)) {
      if (spec.startsWith('.')) visit(`${resolve(dirname(file), spec)}.ts`);
      else external.add(spec);
    }
  };
  visit(resolve(__dirname, '..', entry));
  return external;
}

it.each(['index.ts', 'testing.ts'])('%s imports only Foundation', (entry) => {
  expect([...externalImports(entry)]).toEqual(['syzygy-foundation-rn']);
});

it('UTF-8 helpers match Node', () => {
  const text = 'a é € 😀 \ud800';
  expect(Buffer.from(utf8Encode(text))).toEqual(Buffer.from(text));
  expect(utf8Decode(utf8Encode(text))).toBe(Buffer.from(text).toString());
  const bad = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xff, 0xc3]);
  expect(utf8Decode(bad)).toBe('a\ufffd\ufffd');
});

it('works without TextDecoder, TextEncoder, atob, URL or crypto', async () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const names = ['TextDecoder', 'TextEncoder', 'atob', 'URL', 'URLSearchParams', 'crypto'];
  const saved = names.map((n) => Object.getOwnPropertyDescriptor(globals, n));
  names.forEach((n) => Object.defineProperty(globals, n, { value: undefined, configurable: true }));
  try {
    jest.resetModules();
    const main = await import('../index');
    expect(main.extractExpFromJwt('h.eyJleHAiOjF9.s')?.millisecondsSinceEpoch).toBe(1000);
    expect(main.isHostAllowed('https://a.test/x', ['a.test'])).toBe(true);
    const provider = new main.NetworkRemoteConfigProvider({
      configUrl: 'https://a.test',
      network: new main.FetchNetworkClient({
        fetch: async () => ({
          status: 200,
          headers: { forEach: () => undefined },
          arrayBuffer: async () => new Uint8Array([123, 125]).buffer,
        }),
      }),
    });
    await expect(provider.fetch()).resolves.toBeUndefined();
  } finally {
    names.forEach((n, i) => {
      const descriptor = saved[i];
      if (descriptor) Object.defineProperty(globals, n, descriptor);
      else delete globals[n];
    });
  }
});
