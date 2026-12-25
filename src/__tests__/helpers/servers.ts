/** Real local HTTP and WebSocket servers for tests (no dependencies). */
import { createHash } from 'crypto';
import { createServer } from 'http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'http';
import type { AddressInfo, Socket } from 'net';

export interface Received {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface TestServer {
  url: string;
  wsUrl: string;
  requests: Received[];
  handshakes: IncomingHttpHeaders[];
  /** Text frames received over WebSocket. */
  messages: string[];
  sockets: Set<Socket>;
  close(): Promise<void>;
}

export interface ServerOptions {
  http?: (request: Received, response: ServerResponse) => void;
  /** Return `false` to refuse the WebSocket handshake. */
  accept?: () => boolean;
}

/** Encodes an unmasked server frame. */
export function frame(opcode: number, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload]);
}

function onUpgrade(server: TestServer, req: IncomingMessage, socket: Socket): void {
  server.sockets.add(socket);
  socket.on('close', () => server.sockets.delete(socket));
  socket.on('error', () => undefined);
  const accept = createHash('sha1')
    .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  let buffer = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 6) {
      const length = buffer[1] & 0x7f;
      if (buffer.length < 6 + length) return;
      const opcode = buffer[0] & 0x0f;
      const mask = buffer.subarray(2, 6);
      const payload = Buffer.from(buffer.subarray(6, 6 + length).map((b, i) => b ^ mask[i % 4]));
      buffer = buffer.subarray(6 + length);
      if (opcode === 8) {
        socket.end(frame(8, payload));
      } else {
        if (opcode === 1) server.messages.push(payload.toString());
        socket.write(frame(opcode, payload)); // echo
      }
    }
  });
}

export async function startServer(options: ServerOptions = {}): Promise<TestServer> {
  const node = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const received: Received = {
        method: req.method ?? '',
        path: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      };
      server.requests.push(received);
      if (options.http) options.http(received, res);
      else res.end('ok');
    });
  });
  const server: TestServer = {
    url: '',
    wsUrl: '',
    requests: [],
    handshakes: [],
    messages: [],
    sockets: new Set(),
    close: () =>
      new Promise((resolve) => {
        server.sockets.forEach((s) => s.destroy());
        node.closeAllConnections();
        node.close(() => resolve());
      }),
  };
  node.on('upgrade', (req: IncomingMessage, socket: Socket) => {
    server.handshakes.push(req.headers);
    if (options.accept?.() === false) {
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      return;
    }
    onUpgrade(server, req, socket);
  });
  await new Promise<void>((resolve) => node.listen(0, '127.0.0.1', resolve));
  const { port } = node.address() as AddressInfo;
  server.url = `http://127.0.0.1:${port}`;
  server.wsUrl = `ws://127.0.0.1:${port}`;
  return server;
}

export async function until(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
