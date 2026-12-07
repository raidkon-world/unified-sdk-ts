import { decode, encode } from '@msgpack/msgpack';
import { Socket } from 'node:net';
import { sleep, toNativePromise } from '../async/promise.js';
import { StreamInterface } from '../stream/index.js';

export const FrameCtrl = 0x01;
export const FrameBlobStream = 0x02;
export const BlobInlineMax = 64 * 1024;
export const BlobRefTag = '@blob';
export type Bytes = string | Uint8Array;

export const Op = {
  ConnHello: 'conn.hello',
  ConnHelloAck: 'conn.hello.ack',
  MessageSend: 'message.send',
  MessageSendAck: 'message.send.ack',
  CallInvoke: 'call.invoke',
  CallCancel: 'call.cancel',
  CallResolve: 'call.resolve',
  CallReject: 'call.reject',
  Ping: 'ping',
  Pong: 'pong',
} as const;

export type Data = Record<string, unknown>;

export interface Envelope {
  v: number;
  op: string;
  conn: string;
  req: number;
  body: Data;
}

export class Blob {
  static readonly FORMAT_RAW = 1;
  static readonly FORMAT_BIN = 2;

  constructor(
    private readonly payload: Bytes,
    private readonly kind: number = Blob.FORMAT_RAW,
  ) {}

  format(): number {
    return this.kind;
  }

  bytes(): Bytes {
    return this.payload;
  }
}

export function readFrame(buf: Buffer, offset = 0): { frame: Buffer; type: number; rest: number } | null {
  if (buf.length - offset < 5) return null;
  const type = buf[offset];
  const len = buf.readUInt32LE(offset + 1);
  if (buf.length - offset < 5 + len) return null;
  const body = buf.subarray(offset + 5, offset + 5 + len);
  return { frame: body, type, rest: offset + 5 + len };
}

export function writeFrame(type: number, body: Buffer): Buffer {
  const hdr = Buffer.alloc(5);
  hdr[0] = type;
  hdr.writeUInt32LE(body.length, 1);
  return Buffer.concat([hdr, body]);
}

export function packEnvelope(op: string, conn: string, req: number, body: Data): Buffer {
  const env: Envelope = { v: 2, op, conn, req, body: body ?? {} };
  return Buffer.from(encode(env));
}

export function unpackEnvelope(raw: Buffer): Envelope {
  return decode(raw) as Envelope;
}

export class FramedConn {
  private buffer = Buffer.alloc(0);
  private nextBlobId = 0;
  private pendingBlobs = new Map<number, Buffer>();

  constructor(
    private readonly stream: StreamInterface | Socket,
    private writeLock: Promise<void> = Promise.resolve(),
  ) {}

  private isStreamInterface(value: unknown): value is StreamInterface {
    return Boolean(
      value
      && typeof (value as StreamInterface).read === 'function'
      && typeof (value as StreamInterface).write === 'function'
      && typeof (value as StreamInterface).isClosed === 'function'
      && typeof (value as StreamInterface).eof === 'function',
    );
  }

  private async writeRaw(data: Buffer): Promise<void> {
    if (this.isStreamInterface(this.stream)) {
      this.stream.write(data);
      return;
    }
    await new Promise<void>((resolve, reject) => {
      this.stream.write(data, (err) => (err ? reject(err) : resolve()));
    });
  }

  private isClosed(): boolean {
    if (this.isStreamInterface(this.stream)) {
      return this.stream.isClosed() || this.stream.eof();
    }
    return this.stream.destroyed;
  }

  private async readRaw(): Promise<Buffer> {
    if (this.isStreamInterface(this.stream)) {
      const raw = this.stream.read(0);
      return Buffer.from(typeof raw === 'string' ? Buffer.from(raw) : raw);
    }
    const socket = this.stream as Socket;
    return new Promise<Buffer>((resolve, reject) => {
      socket.once('data', (d: Buffer | string) => resolve(Buffer.from(d)));
      socket.once('error', reject);
      socket.once('end', () => resolve(Buffer.alloc(0)));
    });
  }

  private async lockedWrite(fn: () => Promise<void>): Promise<void> {
    const prev = this.writeLock;
    let release!: () => void;
    this.writeLock = new Promise((r) => { release = r; });
    await prev;
    try {
      await fn();
    } finally {
      release();
    }
  }

  async writeEnvelope(op: string, conn: string, req: number, body: Data): Promise<void> {
    const { encodedBody, blobFrames } = this.encodeBlobs(body ?? {});
    const ctrl = writeFrame(FrameCtrl, packEnvelope(op, conn, req, encodedBody));
    await this.lockedWrite(async () => {
      for (const bf of blobFrames) {
        await this.writeRaw(bf);
      }
      await this.writeRaw(ctrl);
    });
  }

  async readEnvelope(): Promise<Envelope> {
    for (;;) {
      const env = this.tryParse();
      if (env) return env;
      if (this.isClosed()) {
        throw new Error('stream closed');
      }
      const chunk = await this.readRaw();
      if (chunk.length === 0) {
        await toNativePromise(sleep(5));
        continue;
      }
      this.buffer = Buffer.concat([this.buffer, chunk]);
    }
  }

  private tryParse(): Envelope | null {
    let off = 0;
    while (off < this.buffer.length) {
      const fr = readFrame(this.buffer, off);
      if (!fr) return null;
      off = fr.rest;
      if (fr.type === FrameBlobStream) {
        const id = fr.frame.readUInt32LE(0);
        const sz = Number(fr.frame.readBigUInt64LE(4));
        this.pendingBlobs.set(id, fr.frame.subarray(12, 12 + sz));
        continue;
      }
      if (fr.type === FrameCtrl) {
        const env = unpackEnvelope(fr.frame);
        env.body = resolveBlobs(env.body ?? {}, this.pendingBlobs);
        this.pendingBlobs.clear();
        this.buffer = this.buffer.subarray(off);
        return env;
      }
    }
    return null;
  }

  private encodeBlobs(body: Data): { encodedBody: Data; blobFrames: Buffer[] } {
    const out: Data = {};
    const blobFrames: Buffer[] = [];
    for (const [k, v] of Object.entries(body)) {
      const blobBytes = v instanceof Blob ? toBuffer(v.bytes()) : Buffer.isBuffer(v) ? v : null;
      if (blobBytes && blobBytes.length > BlobInlineMax) {
        this.nextBlobId++;
        const id = this.nextBlobId;
        const hdr = Buffer.alloc(12);
        hdr.writeUInt32LE(id, 0);
        hdr.writeBigUInt64LE(BigInt(blobBytes.length), 4);
        blobFrames.push(writeFrame(FrameBlobStream, Buffer.concat([hdr, blobBytes])));
        out[k] = [BlobRefTag, id];
      } else {
        out[k] = v instanceof Blob ? toBuffer(v.bytes()) : v;
      }
    }
    return { encodedBody: out, blobFrames };
  }
}

function toBuffer(bytes: Bytes): Buffer {
  return typeof bytes === 'string' ? Buffer.from(bytes) : Buffer.from(bytes);
}

function resolveBlobs(body: Data, blobs: Map<number, Buffer>): Data {
  const out: Data = {};
  for (const [k, v] of Object.entries(body)) {
    out[k] = resolveValue(v, blobs);
  }
  return out;
}

function resolveValue(v: unknown, blobs: Map<number, Buffer>): unknown {
  if (Array.isArray(v) && v.length === 2 && v[0] === BlobRefTag && typeof v[1] === 'number') {
    return blobs.get(v[1]) ?? Buffer.alloc(0);
  }
  if (v && typeof v === 'object' && !Buffer.isBuffer(v)) {
    return resolveBlobs(v as Data, blobs);
  }
  return v;
}
