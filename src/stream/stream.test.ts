import { PassThrough, Writable } from 'node:stream';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { NodeStream } from './nodeStream.js';
import { ProxyStream } from './proxy.js';
import { SocketStream } from './socketStream.js';
import { CryptoMethod, LockOperation } from './types.js';
import * as streamIndex from './index.js';

function mockStream() {
  const stream = {
    close: vi.fn(),
    isClosed: vi.fn(() => false),
    getUri: vi.fn(() => 'mock://'),
    read: vi.fn(() => Buffer.from('r')),
    write: vi.fn(() => 1),
    eof: vi.fn(() => false),
    flush: vi.fn(),
    seek: vi.fn(() => 0),
    tell: vi.fn(() => 10),
    getStat: vi.fn(() => null),
    isReadable: vi.fn(() => true),
    isWritable: vi.fn(() => true),
    isSeekable: vi.fn(() => false),
    isBinary: vi.fn(() => true),
    isTimedOut: vi.fn(() => false),
    isBlocking: vi.fn(() => true),
    getUnreadBytes: vi.fn(() => 0),
    isReadableForSelect: vi.fn(() => true),
    isWritableForSelect: vi.fn(() => true),
    isExceptForSelect: vi.fn(() => false),
    setBlocking: vi.fn(),
    setReadTimeout: vi.fn(),
    setChunkSize: vi.fn(),
    setReadBuffer: vi.fn(),
    setWriteBuffer: vi.fn(),
    getReadTimeoutSeconds: vi.fn(() => 1),
    getReadTimeoutMicroseconds: vi.fn(() => 2),
    getChunkSize: vi.fn(() => 3),
    getReadBuffer: vi.fn(() => 4),
    getWriteBuffer: vi.fn(() => 5),
    supportsLock: vi.fn(() => false),
    lock: vi.fn(() => false),
    unlock: vi.fn(() => false),
    isTty: vi.fn(() => false),
    isLocal: vi.fn(() => true),
  };
  return stream;
}

describe('stream module', () => {
  it('exports stream API', () => {
    expect(streamIndex.NodeStream).toBe(NodeStream);
    expect(streamIndex.ProxyStream).toBe(ProxyStream);
    expect(streamIndex.SocketStream).toBe(SocketStream);
    expect(LockOperation.Shared).toBe('shared');
    expect(CryptoMethod.TlsClient).toBe('tls_client');
  });

  it('ProxyStream applies hooks and delegates all operations', () => {
    const inner = mockStream();
    const proxy = new ProxyStream(inner, {
      onRead: (x) => (typeof x === 'string' ? x.toUpperCase() : Buffer.from(x.toString().toUpperCase())),
      onWrite: (x) => (typeof x === 'string' ? `${x}!` : Buffer.from(`${x.toString()}!`)),
    });

    expect(Buffer.from(proxy.read(1)).toString()).toBe('R');
    expect(proxy.write('a')).toBe(1);
    expect(inner.write).toHaveBeenCalledWith('a!');
    proxy.flush();
    proxy.close();
    proxy.isClosed();
    proxy.getUri();
    proxy.eof();
    proxy.seek(1, 0);
    proxy.tell();
    proxy.getStat();
    proxy.isReadable();
    proxy.isWritable();
    proxy.isSeekable();
    proxy.isBinary();
    proxy.isTimedOut();
    proxy.isBlocking();
    proxy.getUnreadBytes();
    proxy.isReadableForSelect();
    proxy.isWritableForSelect();
    proxy.isExceptForSelect();
    proxy.setBlocking(false);
    proxy.setReadTimeout(1, 2);
    proxy.setChunkSize(1);
    proxy.setReadBuffer(1);
    proxy.setWriteBuffer(1);
    proxy.getReadTimeoutSeconds();
    proxy.getReadTimeoutMicroseconds();
    proxy.getChunkSize();
    proxy.getReadBuffer();
    proxy.getWriteBuffer();
    proxy.supportsLock();
    proxy.lock(LockOperation.Exclusive);
    proxy.unlock();
    proxy.isTty();
    proxy.isLocal();
    expect(inner.close).toHaveBeenCalled();
  });

  it('NodeStream handles read/write lifecycle and config', async () => {
    const readable = new PassThrough();
    const writable = new PassThrough();
    const chunks: Buffer[] = [];
    writable.on('data', (c) => chunks.push(Buffer.from(c)));
    const stream = new NodeStream({ readable, writable, uri: 'file:///tmp/x' });

    readable.write('abc');
    readable.write('def');
    await new Promise((r) => setImmediate(r));

    expect(Buffer.from(stream.read(2)).toString()).toBe('ab');
    expect(Buffer.from(stream.read(0)).toString()).toBe('cdef');
    expect(stream.getUnreadBytes()).toBe(0);
    expect(stream.read(-1)).toEqual(Buffer.alloc(0));
    expect(stream.getUri()).toBe('file:///tmp/x');
    expect(stream.tell()).toBe(6);

    expect(stream.write('z')).toBe(1);
    expect(Buffer.concat(chunks).toString()).toContain('z');
    stream.flush();
    expect(stream.eof()).toBe(false);
    readable.end();
    await once(readable, 'end');
    expect(stream.eof()).toBe(true);

    stream.setBlocking(false);
    stream.setReadTimeout(1, 2);
    stream.setChunkSize(3);
    stream.setReadBuffer(4);
    stream.setWriteBuffer(5);
    expect(stream.isBlocking()).toBe(false);
    expect(stream.getReadTimeoutSeconds()).toBe(1);
    expect(stream.getReadTimeoutMicroseconds()).toBe(2);
    expect(stream.getChunkSize()).toBe(3);
    expect(stream.getReadBuffer()).toBe(4);
    expect(stream.getWriteBuffer()).toBe(5);
    expect(stream.isReadableForSelect()).toBe(false);
    expect(stream.isWritableForSelect()).toBe(true);
    expect(stream.isExceptForSelect()).toBe(false);
    expect(stream.seek(0)).toBe(-1);
    expect(stream.isSeekable()).toBe(false);
    expect(stream.isBinary()).toBe(true);
    expect(stream.supportsLock()).toBe(false);
    expect(stream.lock(LockOperation.Shared)).toBe(false);
    expect(stream.unlock()).toBe(false);
    expect(stream.isTty()).toBe(false);
    expect(stream.isLocal()).toBe(true);
    expect(stream.getStat()).toBeNull();

    const writeAlwaysFalse = new Writable({
      write(_chunk, _enc, cb) {
        cb();
      },
    });
    const originalWrite = writeAlwaysFalse.write.bind(writeAlwaysFalse);
    vi.spyOn(writeAlwaysFalse, 'write').mockImplementation(((chunk: any, cb?: any) => {
      originalWrite(chunk, cb);
      return false;
    }) as any);
    const timedOutStream = new NodeStream({ writable: writeAlwaysFalse });
    timedOutStream.write('x');
    expect(timedOutStream.isTimedOut()).toBe(true);

    stream.close();
    stream.close();
    expect(stream.isClosed()).toBe(true);
    expect(stream.write('k')).toBe(0);
    expect(stream.read(1)).toEqual(Buffer.alloc(0));
    expect(stream.tell()).toBe(0);
  });

  it('SocketStream connect/getSocket works and errors propagate', async () => {
    const socketPath = join(tmpdir(), `stream-test-${process.pid}-${Date.now()}.sock`);
    const server = createServer();
    const accepted = new Promise((resolve) => server.once('connection', resolve));
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));

    const stream = await SocketStream.connect(socketPath);
    expect(stream.getUri()).toBe(socketPath);
    expect(stream.getSocket().destroyed).toBe(false);
    await accepted;
    stream.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      unlinkSync(socketPath);
    } catch {
      // ignored
    }

    await expect(SocketStream.connect(`${socketPath}.missing`)).rejects.toBeInstanceOf(Error);
  });

  it('SocketStream exposes crypto interface', () => {
    const socket = new PassThrough();
    const stream = new SocketStream(socket as any, 'tcp://mock');
    expect(stream.isCryptoEnabled()).toBe(false);
    expect(stream.getCryptoMeta()).toBeNull();
    expect(stream.enableCrypto(false)).toBe(true);
    expect(stream.enableCrypto(true)).toBe(false);
  });
});
