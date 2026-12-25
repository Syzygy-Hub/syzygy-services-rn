import { SyzygyErrorCode, WebSocketError } from 'syzygy-foundation-rn';
import type { WebSocketConnectionState, WebSocketMessage } from 'syzygy-foundation-rn';

import { InMemoryWebSocketProvider } from '../../testing/InMemoryWebSocketProvider';
import { NativeWebSocketProvider } from '../../websocket/WebSocketProvider';
import type {
  NativeWebSocketProviderOptions,
  WebSocketFactory,
  WebSocketLike,
} from '../../websocket/WebSocketProvider';
import { startServer, until } from '../helpers/servers';
import type { TestServer } from '../helpers/servers';

type Undici = new (url: string, init?: { headers?: Record<string, string> }) => WebSocketLike;

/** Node's WebSocket takes headers differently from React Native's. */
const factory: WebSocketFactory = (url, headers) =>
  new (globalThis as unknown as { WebSocket: Undici }).WebSocket(url, { headers });

let server: TestServer;
let accept = true;
const providers: NativeWebSocketProvider[] = [];

beforeAll(async () => {
  server = await startServer({ accept: () => accept });
});
afterAll(() => server.close());
beforeEach(() => {
  accept = true;
  server.handshakes.length = 0;
  server.messages.length = 0;
});
afterEach(() => {
  providers.splice(0).forEach((p) => p.dispose());
});

function make(options: NativeWebSocketProviderOptions = {}): {
  ws: NativeWebSocketProvider;
  states: WebSocketConnectionState[];
  messages: WebSocketMessage[];
} {
  const ws = new NativeWebSocketProvider({
    webSocketFactory: factory,
    reconnectBaseDelayMs: 5,
    ...options,
  });
  providers.push(ws);
  const states: WebSocketConnectionState[] = [];
  const messages: WebSocketMessage[] = [];
  ws.onStateChange((s) => states.push(s));
  ws.onMessage((m) => messages.push(m));
  return { ws, states, messages };
}

const drop = (): void => server.sockets.forEach((s) => s.destroy());
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('NativeWebSocketProvider (real sockets)', () => {
  it('connects, sends and receives text and binary', async () => {
    const { ws, messages, states } = make();
    await ws.connect(server.wsUrl);
    expect(states).toEqual(['connecting', 'connected']);
    await ws.sendText('hi');
    await ws.sendBinary(new Uint8Array([1, 2]));
    await until(() => messages.length === 2);
    expect(messages).toEqual(['hi', new Uint8Array([1, 2])]);
  });

  it('rejects when the handshake fails, without retrying', async () => {
    accept = false;
    const { ws } = make();
    await expect(ws.connect(server.wsUrl)).rejects.toBeInstanceOf(WebSocketError);
    expect(ws.connectionState).toBe('disconnected');
    await wait(40);
    expect(server.handshakes).toHaveLength(1);
  });

  it('times out a handshake that never completes', async () => {
    const hung: WebSocketFactory = () => ({
      binaryType: '',
      onopen: null,
      onclose: null,
      onerror: null,
      onmessage: null,
      send: jest.fn(),
      close: jest.fn(),
    });
    const { ws } = make({ webSocketFactory: hung, connectTimeoutMs: 20 });
    await expect(ws.connect('ws://x')).rejects.toMatchObject({ code: SyzygyErrorCode.timeout });
  });

  it('send throws the not-connected error', async () => {
    const { ws } = make();
    await expect(ws.sendText('x')).rejects.toMatchObject({
      code: SyzygyErrorCode.networkUnavailable,
    });
    await expect(ws.sendBinary(new Uint8Array([1]))).rejects.toBeInstanceOf(WebSocketError);
  });

  it('disconnect stays disconnected and keeps handlers (ws-disconnect)', async () => {
    const { ws, messages } = make();
    await ws.connect(server.wsUrl);
    ws.disconnect();
    ws.disconnect();
    await wait(40);
    expect(ws.connectionState).toBe('disconnected');
    expect(server.handshakes).toHaveLength(1);
    await ws.connect(server.wsUrl);
    await ws.sendText('again');
    await until(() => messages.includes('again'));
  });

  it('disconnect before connect, or during it, is safe', async () => {
    const { ws } = make();
    ws.disconnect();
    const pending = ws.connect(server.wsUrl);
    ws.disconnect();
    await expect(pending).rejects.toMatchObject({ code: SyzygyErrorCode.cancelled });
    await wait(30);
    expect(ws.connectionState).toBe('disconnected');
    expect(server.sockets.size).toBe(0);
  });

  it('concurrent connect calls make one socket', async () => {
    const { ws } = make();
    await Promise.all([ws.connect(server.wsUrl), ws.connect(server.wsUrl)]);
    await ws.connect(server.wsUrl);
    expect(server.handshakes).toHaveLength(1);
  });

  it('a connect to another URL leaves one socket and ignores the old one', async () => {
    const { ws, messages } = make();
    const first = ws.connect(`${server.wsUrl}/a`);
    const second = ws.connect(`${server.wsUrl}/b`);
    await expect(first).rejects.toBeInstanceOf(WebSocketError);
    await second;
    await wait(30);
    expect(server.sockets.size).toBe(1);
    await ws.sendText('one');
    await until(() => messages.length === 1);
  });

  it('reconnects after a drop and resets the counter', async () => {
    const { ws, states } = make({ maxReconnectAttempts: 1 });
    await ws.connect(server.wsUrl);
    for (let round = 2; round <= 4; round++) {
      states.length = 0;
      drop();
      await until(() => server.handshakes.length === round && ws.connectionState === 'connected');
      expect(states).toEqual(['connecting', 'connected']);
    }
  });

  it('gives up after 3 failed reconnections', async () => {
    const { ws, states } = make();
    await ws.connect(server.wsUrl);
    accept = false;
    states.length = 0;
    drop();
    await until(() => ws.connectionState === 'disconnected');
    await wait(40);
    expect(server.handshakes).toHaveLength(4);
    expect(states).toEqual(['connecting', 'disconnected']);
  });

  it('disconnect cancels a pending reconnection', async () => {
    const { ws } = make({ reconnectBaseDelayMs: 200 });
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
    await ws.connect(server.wsUrl);
    drop();
    await until(() => ws.connectionState === 'connecting');
    ws.disconnect();
    await wait(150);
    expect(server.handshakes).toHaveLength(1);
    jest.restoreAllMocks();
  });

  it('asks the header provider on every attempt', async () => {
    let n = 0;
    const { ws } = make({ headers: async () => ({ 'x-attempt': String(++n) }) });
    await ws.connect(server.wsUrl);
    drop();
    await until(() => server.handshakes.length === 2);
    expect(server.handshakes.map((h) => h['x-attempt'])).toEqual(['1', '2']);
  });

  it('passes static headers to React Native style WebSocket by default', async () => {
    const original = globalThis.WebSocket;
    const args: unknown[][] = [];
    globalThis.WebSocket = class {
      constructor(...a: unknown[]) {
        args.push(a);
        throw new Error('stop');
      }
    } as unknown as typeof WebSocket;
    const ws = new NativeWebSocketProvider({ headers: { a: 'b' } });
    await expect(ws.connect('ws://x')).rejects.toBeInstanceOf(WebSocketError);
    globalThis.WebSocket = original;
    expect(args[0]).toEqual(['ws://x', undefined, { headers: { a: 'b' } }]);
  });

  it('sends the heartbeat message only when configured', async () => {
    const quiet = make({ heartbeatIntervalMs: 5 });
    await quiet.ws.connect(server.wsUrl);
    await wait(30);
    expect(server.messages).toEqual([]);
    quiet.ws.disconnect();
    const loud = make({ heartbeatMessage: 'ping', heartbeatIntervalMs: 5 });
    await loud.ws.connect(server.wsUrl);
    await until(() => server.messages.length >= 2);
    loud.ws.disconnect();
    const count = server.messages.length;
    await wait(30);
    expect(server.messages.length).toBeLessThanOrEqual(count + 1);
  });

  it('dispose closes, releases handlers and rejects later use', async () => {
    const { ws, states } = make();
    await ws.connect(server.wsUrl);
    ws.dispose();
    ws.dispose();
    expect(states[states.length - 1]).toBe('disconnected');
    await expect(ws.connect(server.wsUrl)).rejects.toBeInstanceOf(WebSocketError);
    await expect(ws.sendText('x')).rejects.toBeInstanceOf(WebSocketError);
  });
});

describe('InMemoryWebSocketProvider', () => {
  it('records sends, delivers messages and keeps handlers across disconnect', async () => {
    const ws = new InMemoryWebSocketProvider();
    const seen: WebSocketMessage[] = [];
    const off = ws.onMessage((m) => seen.push(m));
    await expect(ws.sendText('x')).rejects.toBeInstanceOf(WebSocketError);
    await ws.connect('ws://x');
    await ws.sendText('t');
    await ws.sendBinary(new Uint8Array([1]));
    expect(ws.sentMessages).toEqual(['t', new Uint8Array([1])]);
    ws.disconnect();
    ws.simulateMessage('a');
    off();
    ws.simulateMessage('b');
    expect(seen).toEqual(['a']);
  });

  it('tracks state and throws after dispose', async () => {
    const ws = new InMemoryWebSocketProvider();
    const states: WebSocketConnectionState[] = [];
    ws.onStateChange((s) => states.push(s));
    await ws.connect('ws://x');
    ws.simulateDisconnect();
    expect(states).toEqual(['connecting', 'connected', 'disconnected']);
    ws.dispose();
    await expect(ws.connect('ws://x')).rejects.toBeInstanceOf(WebSocketError);
  });
});
