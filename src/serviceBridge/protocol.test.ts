import { createConnection, createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  Blob,
  BlobInlineMax,
  BlobRefTag,
  FrameBlobStream,
  FrameCtrl,
  FramedConn,
  Op,
  packEnvelope,
  readFrame,
  unpackEnvelope,
  writeFrame,
} from './protocol.js';

describe('protocol frames', () => {
  it('writeFrame/readFrame roundtrip', () => {
    const body = Buffer.from('hello');
    const framed = writeFrame(FrameCtrl, body);
    const parsed = readFrame(framed, 0);
    expect(parsed).not.toBeNull();
    expect(parsed!.type).toBe(FrameCtrl);
    expect(parsed!.frame.equals(body)).toBe(true);
    expect(parsed!.rest).toBe(framed.length);
  });

  it('readFrame returns null for partial buffer', () => {
    const framed = writeFrame(FrameCtrl, Buffer.from('x'));
    expect(readFrame(framed.subarray(0, 3), 0)).toBeNull();
  });

  it('packEnvelope/unpackEnvelope v2', () => {
    const raw = packEnvelope(Op.ConnHello, '', 0, { role: 'client' });
    const env = unpackEnvelope(raw);
    expect(env.v).toBe(2);
    expect(env.op).toBe(Op.ConnHello);
    expect(env.body.role).toBe('client');
  });
});

describe('FramedConn', () => {
  it('sends large blob as BLOB_STREAM with @blob ref', async () => {
    const { a, b, close } = await socketPair();
    const writer = new FramedConn(a);
    const reader = new FramedConn(b);

    const large = Buffer.alloc(BlobInlineMax + 1, 0x42);
    const [, env] = await Promise.all([
      writer.writeEnvelope(Op.CallResolve, 'c1', 1, { payload: large }),
      reader.readEnvelope(),
    ]);

    expect(Buffer.isBuffer(env.body.payload)).toBe(true);
    expect((env.body.payload as Buffer).equals(large)).toBe(true);
    await close();
  });

  it('keeps inline blob inside CTRL', async () => {
    const { a, b, close } = await socketPair();
    const writer = new FramedConn(a);
    const reader = new FramedConn(b);

    const inline = Buffer.alloc(128, 0x11);
    const [, env] = await Promise.all([
      writer.writeEnvelope(Op.MessageSend, 'c1', 2, { data: inline }),
      reader.readEnvelope(),
    ]);

    expect(Buffer.isBuffer(env.body.data)).toBe(true);
    expect((env.body.data as Buffer).equals(inline)).toBe(true);
    await close();
  });

  it('encodes large string Blob payloads via blob stream', async () => {
    const { a, b, close } = await socketPair();
    const writer = new FramedConn(a);
    const reader = new FramedConn(b);
    const large = 'x'.repeat(BlobInlineMax + 1);
    const [, env] = await Promise.all([
      writer.writeEnvelope(Op.CallResolve, 'c1', 4, { payload: new Blob(large, Blob.FORMAT_BIN) }),
      reader.readEnvelope(),
    ]);
    expect(Buffer.isBuffer(env.body.payload)).toBe(true);
    expect((env.body.payload as Buffer).toString()).toBe(large);
    await close();
  });

  it('resolves nested @blob refs', async () => {
    const { a, b, close } = await socketPair();
    const reader = new FramedConn(b);

    const blob = Buffer.from('nested-blob');
    const ctrlBody = { nested: { file: [BlobRefTag, 1] } };
    const hdr = Buffer.alloc(12);
    hdr.writeUInt32LE(1, 0);
    hdr.writeBigUInt64LE(BigInt(blob.length), 4);
    const blobFrame = writeFrame(FrameBlobStream, Buffer.concat([hdr, blob]));
    const ctrl = writeFrame(FrameCtrl, packEnvelope(Op.CallResolve, 'c1', 3, ctrlBody));

    await new Promise<void>((resolve, reject) => {
      a.write(Buffer.concat([blobFrame, ctrl]), (err) => (err ? reject(err) : resolve()));
    });

    const env = await reader.readEnvelope();
    const nested = env.body.nested as { file: Buffer };
    expect(Buffer.isBuffer(nested.file)).toBe(true);
    expect(nested.file.toString()).toBe('nested-blob');
    await close();
  });
});

async function socketPair(): Promise<{ a: Socket; b: Socket; close: () => Promise<void> }> {
  const path = join(tmpdir(), `st-vitest-${process.pid}-${Date.now()}.sock`);
  const server = createServer();
  const bPromise = new Promise<Socket>((resolve) => {
    server.once('connection', resolve);
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const a = createConnection(path);
  await once(a, 'connect');
  const b = await bPromise;
  return {
    a,
    b,
    close: async () => {
      a.destroy();
      b.destroy();
      await new Promise<void>((r) => server.close(() => r()));
      try {
        unlinkSync(path);
      } catch {
        /* ok */
      }
    },
  };
}
