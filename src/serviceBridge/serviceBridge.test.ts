import { createServer, createConnection, type Socket } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { unlinkSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { CallPromise, TransportPromise, toNativePromise, timeout as timeoutPromise } from '../async/index.js';
import { CallRejectedError, ProtocolError, ServiceBridgeError, SocketError } from './exceptions.js';
import { Client } from './client.js';
import { Server } from './server.js';
import { SocketStream } from '../stream/socketStream.js';
import type { StreamInterface } from '../stream/types.js';
import { Blob, BlobInlineMax, FramedConn, Op, packEnvelope, readFrame, unpackEnvelope, writeFrame } from './protocol.js';
import * as bridgeIndex from './index.js';

async function withSocketPath<T>(fn: (socketPath: string) => Promise<T>): Promise<T> {
  const socketPath = join(tmpdir(), `bridge-test-${process.pid}-${Date.now()}-${Math.random()}.sock`);
  try {
    return await fn(socketPath);
  } finally {
    try {
      unlinkSync(socketPath);
    } catch {
      // ignore
    }
  }
}

describe('serviceBridge module', () => {
  it('exports serviceBridge API', () => {
    expect(bridgeIndex.Client).toBe(Client);
    expect(bridgeIndex.Server).toBe(Server);
    expect(bridgeIndex.Op.CallInvoke).toBe(Op.CallInvoke);
    expect(bridgeIndex.BlobInlineMax).toBe(BlobInlineMax);
  });

  it('covers exception hierarchy and options validation', async () => {
    expect(new SocketError('x')).toBeInstanceOf(ServiceBridgeError);
    expect(new ProtocolError('x')).toBeInstanceOf(ServiceBridgeError);
    const rejected = new CallRejectedError('code', 'message', { a: 1 });
    expect(rejected.code).toBe('code');
    expect(rejected.meta).toEqual({ a: 1 });

    expect(() => new Client({})).toThrowError(SocketError);
    expect(() => new Server({})).toThrowError(SocketError);
    const internalServer = new Server({}, true);
    internalServer.close();
  });

  it('encodes/decodes frames and blob metadata', () => {
    const body = Buffer.from('body');
    const framed = writeFrame(1, body);
    const parsed = readFrame(framed, 0);
    expect(parsed?.type).toBe(1);
    expect(parsed?.frame.equals(body)).toBe(true);
    expect(readFrame(Buffer.alloc(2), 0)).toBeNull();
    expect(readFrame(framed.subarray(0, 6), 0)).toBeNull();

    const packed = packEnvelope(Op.MessageSend, 'c1', 7, { x: 1 });
    const env = unpackEnvelope(packed);
    expect(env.v).toBe(2);
    expect(env.op).toBe(Op.MessageSend);
    expect(env.req).toBe(7);

    const blob = new Blob('x', Blob.FORMAT_BIN);
    expect(blob.bytes()).toBe('x');
    expect(blob.format()).toBe(Blob.FORMAT_BIN);
  });

  it('Client/Server send and call integration over unix socket', async () => {
    await withSocketPath(async (socketPath) => {
      const server = new Server({ socket: socketPath });
      let seenMessage = false;
      let seenConn = false;
      server.onEvent((event) => {
        if (event.type === 'newConnection') {
          seenConn = true;
        }
        if (event.type === 'newMessage') {
          seenMessage = true;
          const payload = event.data();
          expect(payload.kind).toBe('message');
        }
        if (event.type === 'newCall') {
          const payload = event.data();
          if (payload.kind === 'ok') {
            event.resolve({ ok: true, echo: payload.kind });
          } else if (payload.kind === 'reject') {
            event.reject(new CallRejectedError('bad', 'bad-call', { reason: 'test' }));
          } else {
            setTimeout(() => {
              if (!event.isCanceled()) {
                event.resolve({ late: true });
              }
            }, 60);
          }
        }
      });

      const loop = toNativePromise(server.loop());
      const client = await Client.connect({ socket: socketPath });
      expect(client.getStream().isClosed()).toBe(false);

      await expect(toNativePromise(client.send({ kind: 'message' }))).resolves.toBe(true);
      expect(seenConn).toBe(true);
      expect(seenMessage).toBe(true);

      const ok = await toNativePromise(client.call({ kind: 'ok' }));
      expect((ok as { ok: boolean }).ok).toBe(true);

      await expect(toNativePromise(client.call({ kind: 'reject' }))).rejects.toBeInstanceOf(CallRejectedError);

      const cancellable = client.call({ kind: 'cancel' });
      cancellable.cancel();
      await expect(toNativePromise(cancellable)).rejects.toThrowError('call cancelled');

      const timeouted = timeoutPromise(client.call({ kind: 'cancel' }), 10);
      await expect(toNativePromise(timeouted)).rejects.toThrowError('timeout');

      client.close();
      server.close();
      await loop;
    });
  });

  it('supports extractToServer routing and event iterator', async () => {
    await withSocketPath(async (socketPath) => {
      const main = new Server({ socket: socketPath });
      let dedicatedSeen = false;
      const iteratorEvents: string[] = [];

      main.onEvent((event) => {
        if (event.type === 'newConnection' && event.isAllowExtract()) {
          const dedicated = event.extractToServer();
          dedicated.onEvent((ev) => {
            if (ev.type === 'newMessage') dedicatedSeen = true;
            if (ev.type === 'newCall') ev.resolve({ routed: true });
          });
          const second = event.extractToServer();
          expect(second).toBe(dedicated);
          expect(event.isAllowExtract()).toBe(false);
        }
      });

      const loop = toNativePromise(main.loop());
      const client = await Client.connect({ socket: socketPath });
      const iterTask = (async () => {
        for await (const ev of main.events()) {
          iteratorEvents.push(ev.type);
          if (iteratorEvents.length > 2) break;
        }
      })();

      await toNativePromise(client.send({ m: 1 }));
      const result = await toNativePromise(client.call({ m: 2 }));
      expect((result as { routed: boolean }).routed).toBe(true);
      expect(dedicatedSeen).toBe(true);

      client.close();
      main.close();
      await Promise.all([loop, iterTask]);
    });
  });

  it('yields events via async iterator', async () => {
    const server = new Server({}, true);
    const iter = server.events();
    const nextEvent = iter.next();
    (server as unknown as { emit: (event: unknown) => void }).emit({
      type: 'newConnection',
      connId: 'c1',
      isAllowExtract: () => false,
      extractToServer: () => server,
    });
    const first = await nextEvent;
    expect(first.value?.type).toBe('newConnection');
    server.close();
  });

  it('FramedConn works with raw sockets and closed-stream errors', async () => {
    await withSocketPath(async (socketPath) => {
      const server = createServer();
      const acceptedPromise = new Promise<Socket>((resolve) => server.once('connection', resolve));
      await new Promise<void>((resolve) => server.listen(socketPath, resolve));
      const client = createConnection(socketPath);
      await once(client, 'connect');
      const accepted = await acceptedPromise;

      const a = new FramedConn(client);
      const b = new FramedConn(accepted);
      await a.writeEnvelope(Op.MessageSend, 'c1', 1, {
        big: Buffer.alloc(BlobInlineMax + 5, 1),
      });
      const env = await b.readEnvelope();
      expect(Buffer.isBuffer(env.body.big)).toBe(true);

      client.destroy();
      accepted.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));

      const closed = new FramedConn({
        read: () => Buffer.alloc(0),
        write: () => 0,
        close: () => undefined,
        isClosed: () => true,
        eof: () => true,
        getUri: () => null,
        flush: () => undefined,
        seek: () => -1,
        tell: () => 0,
        getStat: () => null,
        isReadable: () => true,
        isWritable: () => true,
        isSeekable: () => false,
        isBinary: () => true,
        isTimedOut: () => false,
        isBlocking: () => true,
        getUnreadBytes: () => 0,
        isReadableForSelect: () => false,
        isWritableForSelect: () => false,
        isExceptForSelect: () => false,
        setBlocking: () => undefined,
        setReadTimeout: () => undefined,
        setChunkSize: () => undefined,
        setReadBuffer: () => undefined,
        setWriteBuffer: () => undefined,
        getReadTimeoutSeconds: () => 0,
        getReadTimeoutMicroseconds: () => 0,
        getChunkSize: () => 0,
        getReadBuffer: () => 0,
        getWriteBuffer: () => 0,
        supportsLock: () => false,
        lock: () => false,
        unlock: () => false,
        isTty: () => false,
        isLocal: () => true,
      });
      await expect(closed.readEnvelope()).rejects.toThrowError('stream closed');
    });
  });

  it('works over stream option via socket pair', async () => {
    const socketPath = join(tmpdir(), `bridge-stream-${process.pid}-${Date.now()}.sock`);
    const server = createServer();
    const accepted = new Promise<Socket>((resolve) => server.once('connection', resolve));
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    const rawClient = createConnection(socketPath);
    await once(rawClient, 'connect');
    const rawServer = await accepted;

    const serverBridge = new Server({ stream: new SocketStream(rawServer) });
    let seen = false;
    serverBridge.onEvent((event) => {
      if (event.type === 'newMessage') seen = true;
      if (event.type === 'newCall') event.resolve({ ok: true });
    });
    const loop = toNativePromise(serverBridge.loop(500));
    const client = await Client.connect({ stream: new SocketStream(rawClient) });
    await toNativePromise(client.send({ ping: 1 }));
    const result = await toNativePromise(client.call({ ping: 2 }));
    expect(seen).toBe(true);
    expect((result as { ok: boolean }).ok).toBe(true);
    client.close();
    serverBridge.close();
    await loop;
    try {
      unlinkSync(socketPath);
    } catch {
      // ignore
    }
  });

  it('loop resolves after timeout when ms is positive', async () => {
    await withSocketPath(async (socketPath) => {
      const server = new Server({ socket: socketPath });
      const loop = toNativePromise(server.loop(30));
      await loop;
      server.close();
    });
  });

  it('handles call cancel on wire', async () => {
    await withSocketPath(async (socketPath) => {
      const server = new Server({ socket: socketPath });
      let cancelSeen = false;
      server.onEvent((event) => {
        if (event.type === 'newCall') {
          setTimeout(() => {
            if (event.isCanceled()) cancelSeen = true;
          }, 80);
        }
      });
      const loop = toNativePromise(server.loop());
      const client = await Client.connect({ socket: socketPath });
      const slow = client.call({ slow: true });
      await new Promise((r) => setTimeout(r, 10));
      slow.cancel();
      await expect(toNativePromise(slow)).rejects.toThrowError('call cancelled');
      await new Promise((r) => setTimeout(r, 100));

      client.close();
      server.close();
      await loop;
      expect(cancelSeen).toBe(true);
    });
  });

  it('covers client dispatch, handshake and reader error paths', async () => {
    const mockStream = {
      read: () => Buffer.alloc(0),
      write: () => 0,
      close: () => {
        throw new Error('close failed');
      },
      isClosed: () => false,
      eof: () => true,
      getUri: () => 'mock://',
      flush: () => undefined,
      seek: () => -1,
      tell: () => 0,
      getStat: () => null,
      isReadable: () => true,
      isWritable: () => true,
      isSeekable: () => false,
      isBinary: () => true,
      isTimedOut: () => false,
      isBlocking: () => true,
      getUnreadBytes: () => 0,
      isReadableForSelect: () => false,
      isWritableForSelect: () => false,
      isExceptForSelect: () => false,
      setBlocking: () => undefined,
      setReadTimeout: () => undefined,
      setChunkSize: () => undefined,
      setReadBuffer: () => undefined,
      setWriteBuffer: () => undefined,
      getReadTimeoutSeconds: () => 0,
      getReadTimeoutMicroseconds: () => 0,
      getChunkSize: () => 0,
      getReadBuffer: () => 0,
      getWriteBuffer: () => 0,
      supportsLock: () => false,
      lock: () => false,
      unlock: () => false,
      isTty: () => false,
      isLocal: () => true,
    };

    const bare = Object.create(Client.prototype) as Client;
    (bare as unknown as { opt: Record<string, never> }).opt = {};
    await expect((bare as unknown as { initialize(): Promise<void> }).initialize()).rejects.toThrow(SocketError);

    const notReady = Object.create(Client.prototype) as Client;
    (notReady as unknown as { transport?: StreamInterface }).transport = undefined;
    expect(() => notReady.getStream()).toThrow(SocketError);

    const client = Object.create(Client.prototype) as Client;
    const internal = client as unknown as {
      transport: typeof mockStream;
      conn: FramedConn;
      connId: string;
      readerStarted: boolean;
      sendWait: Map<number, TransportPromise<boolean>>;
      callWait: Map<number, CallPromise<unknown>>;
      connected: Promise<void>;
      dispatch(env: { op: string; req: number; body: Record<string, unknown> }): void;
      startReader(): void;
      close(): void;
    };
    internal.sendWait = new Map();
    internal.callWait = new Map();
    internal.connected = Promise.resolve();
    internal.transport = mockStream;
    internal.connId = 'c-test';
    internal.readerStarted = false;
    const pongWrites: unknown[] = [];
    internal.conn = {
      writeEnvelope: async (...args: unknown[]) => {
        pongWrites.push(args);
      },
      readEnvelope: async () => {
        throw new Error('reader boom');
      },
    } as unknown as FramedConn;

    internal.dispatch({ op: Op.Ping, req: 7, body: {} });
    expect(pongWrites[0]).toEqual([Op.Pong, 'c-test', 7, {}]);

    const sendP = new TransportPromise<boolean>();
    const callP = new CallPromise<unknown>();
    internal.sendWait.set(1, sendP);
    internal.callWait.set(2, callP);
    internal.dispatch({ op: Op.MessageSendAck, req: 1, body: {} });
    internal.dispatch({ op: Op.CallResolve, req: 2, body: { x: 1 } });
    expect(sendP.data()).toBe(true);
    expect(callP.data()).toEqual({ x: 1 });

    const rejectP = new CallPromise<unknown>();
    internal.callWait.set(3, rejectP);
    internal.dispatch({ op: Op.CallReject, req: 3, body: { code: 'E', message: 'm' } });
    expect(rejectP.error()).toBeInstanceOf(CallRejectedError);

    const pendingSend = new TransportPromise<boolean>();
    const pendingCall = new CallPromise<unknown>();
    internal.sendWait.set(10, pendingSend);
    internal.callWait.set(11, pendingCall);
    internal.startReader();
    await new Promise((r) => setTimeout(r, 20));
    expect(pendingSend.isRejected()).toBe(true);
    expect(pendingCall.isRejected()).toBe(true);
    Client.prototype.close.call(client);
  });

  it('server responds to ping envelopes', async () => {
    await withSocketPath(async (socketPath) => {
      const server = new Server({ socket: socketPath });
      const loop = toNativePromise(server.loop(300));
      const client = await Client.connect({ socket: socketPath });
      const conn = (client as unknown as { conn: FramedConn; connId: string }).conn;
      const connId = (client as unknown as { connId: string }).connId;
      await conn.writeEnvelope(Op.Ping, connId, 77, {});
      await new Promise((r) => setTimeout(r, 50));
      client.close();
      server.close();
      await loop;
    });
  });

  it('loop rejects when socket listen fails', async () => {
    const blocked = join(tmpdir(), `bridge-blocked-${process.pid}-${Date.now()}`);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(blocked, 'not-a-socket');
    const server = new Server({ socket: blocked });
    await expect(toNativePromise(server.loop())).rejects.toThrow();
    server.close();
  });
});
