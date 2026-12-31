import type { ConnectivityState } from 'syzygy-foundation-rn';

import { PollingConnectivityProvider } from '../../connectivity/PollingConnectivityProvider';
import { ReportedConnectivityProvider } from '../../connectivity/ReportedConnectivityProvider';
import { urlConnectivityCheck } from '../../connectivity/urlConnectivityCheck';
import type { FetchFunction, FetchRequestInit } from '../../networking/NetworkClient';

function record(provider: ReportedConnectivityProvider | PollingConnectivityProvider): {
  states: ConnectivityState[];
  stop: () => void;
} {
  const states: ConnectivityState[] = [];
  const stop = provider.subscribe((state) => states.push(state));
  return { states, stop };
}

const answer = (status: number): ReturnType<FetchFunction> =>
  Promise.resolve({
    status,
    headers: { forEach: () => undefined },
    arrayBuffer: async () => new ArrayBuffer(0),
  });

afterEach(() => jest.useRealTimers());

describe('ReportedConnectivityProvider', () => {
  it('starts unknown, tells a new listener, and then only changes', () => {
    const provider = new ReportedConnectivityProvider();
    expect([provider.state, provider.isConnected]).toEqual(['unknown', false]);
    const first = record(provider);
    provider.report('unknown');
    provider.report('connected');
    provider.report('connected');
    expect(provider.isConnected).toBe(true);
    const late = record(provider);
    provider.report('disconnected');
    first.stop();
    provider.report('connected');
    expect(first.states).toEqual(['unknown', 'connected', 'disconnected']);
    expect(late.states).toEqual(['connected', 'disconnected', 'connected']);
  });

  it('emits nothing after dispose, which may be called twice', () => {
    const provider = new ReportedConnectivityProvider();
    const before = record(provider);
    provider.dispose();
    provider.dispose();
    const after = record(provider);
    provider.report('connected');
    expect([before.states, after.states, provider.state]).toEqual([['unknown'], [], 'unknown']);
  });

  it('does not give later listeners a state that a listener already replaced', () => {
    const provider = new ReportedConnectivityProvider();
    provider.subscribe((state) => {
      if (state === 'connected') provider.report('disconnected');
    });
    const second = record(provider);
    provider.report('connected');
    expect(second.states).toEqual(['unknown', 'disconnected']);
  });
});

describe('PollingConnectivityProvider', () => {
  it('checks at once, then every 30 s, and on refresh', async () => {
    jest.useFakeTimers();
    const results = [true, true, false];
    const check = jest.fn(async () => results.shift() ?? true);
    const provider = new PollingConnectivityProvider(check);
    const { states } = record(provider);
    expect([check.mock.calls.length, provider.state]).toEqual([1, 'unknown']);
    await jest.advanceTimersByTimeAsync(29_999);
    expect(check).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(2);
    await provider.refresh();
    expect(states).toEqual(['unknown', 'connected', 'disconnected']);
    provider.dispose();
  });

  it('waits the interval after a check ends, and refresh() restarts the wait', async () => {
    jest.useFakeTimers();
    const check = jest.fn(
      () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 400)),
    );
    const provider = new PollingConnectivityProvider(check, 1000);
    await jest.advanceTimersByTimeAsync(1399);
    expect(check).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(900);
    void provider.refresh();
    expect(check).toHaveBeenCalledTimes(3);
    await jest.advanceTimersByTimeAsync(1399);
    expect(check).toHaveBeenCalledTimes(3);
    await jest.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(4);
    provider.dispose();
  });

  it('never polls faster than once a second', async () => {
    jest.useFakeTimers();
    const check = jest.fn(() => true);
    const provider = new PollingConnectivityProvider(check, 5);
    await jest.advanceTimersByTimeAsync(999);
    expect(check).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(2);
    provider.dispose();
  });

  it('never runs two checks at a time', async () => {
    jest.useFakeTimers();
    let finish: (online: boolean) => void = () => undefined;
    const check = jest.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const provider = new PollingConnectivityProvider(check, 1000);
    const waiting = provider.refresh();
    await jest.advanceTimersByTimeAsync(5000);
    expect(check).toHaveBeenCalledTimes(1);
    finish(true);
    await waiting;
    expect(provider.state).toBe('connected');
    await jest.advanceTimersByTimeAsync(1000);
    expect(check).toHaveBeenCalledTimes(2);
    provider.dispose();
  });

  it.each([
    [
      'throws',
      (): boolean => {
        throw new Error('no');
      },
    ],
    ['rejects', (): Promise<boolean> => Promise.reject(new Error('no'))],
  ])('is disconnected when the check %s', async (_name, check) => {
    const provider = new PollingConnectivityProvider(check);
    await provider.refresh();
    expect(provider.state).toBe('disconnected');
    provider.dispose();
  });

  it('stops and emits nothing after dispose', async () => {
    jest.useFakeTimers();
    let finish: (online: boolean) => void = () => undefined;
    const check = jest.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const provider = new PollingConnectivityProvider(check, 1000);
    const { states } = record(provider);
    const waiting = provider.refresh();
    provider.dispose();
    provider.dispose();
    finish(true);
    await waiting;
    await jest.advanceTimersByTimeAsync(5000);
    await provider.refresh();
    expect([check.mock.calls.length, states]).toEqual([1, ['unknown']]);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('urlConnectivityCheck', () => {
  it('sends HEAD and counts any HTTP status as online', async () => {
    const sent: [string, FetchRequestInit][] = [];
    for (const status of [200, 302, 404, 503]) {
      const check = urlConnectivityCheck('https://h.test/ping', (url, init) => {
        sent.push([url, init]);
        return answer(status);
      });
      await expect(check()).resolves.toBe(true);
    }
    expect([sent[0][0], sent[0][1].method]).toEqual(['https://h.test/ping', 'HEAD']);
    expect(sent[0][1].redirect).toBe('manual');
  });

  it('is offline on a transport failure', async () => {
    const rejects = urlConnectivityCheck('https://h.test', () => Promise.reject(new Error('down')));
    const throws = urlConnectivityCheck('https://h.test', () => {
      throw new Error('down');
    });
    const noStatus = urlConnectivityCheck('https://h.test', () => answer(0));
    await expect(Promise.all([rejects(), throws(), noStatus()])).resolves.toEqual([
      false,
      false,
      false,
    ]);
  });

  it('gives up after 5 s and aborts the request', async () => {
    jest.useFakeTimers();
    let signal: AbortSignal | undefined;
    const check = urlConnectivityCheck('https://h.test', (_url, init) => {
      signal = init.signal;
      return new Promise(() => undefined);
    });
    let online: boolean | undefined;
    void check().then((result) => (online = result));
    await jest.advanceTimersByTimeAsync(4999);
    expect(online).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect([online, signal?.aborted]).toEqual([false, true]);
  });
});
