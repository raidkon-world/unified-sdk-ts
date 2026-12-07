import { Readable, Writable } from 'node:stream';
import { Bytes, LockOperation, StatInfo, StreamInterface } from './types.js';

function toBuffer(data: Bytes): Buffer {
  return typeof data === 'string' ? Buffer.from(data) : Buffer.from(data);
}

export class NodeStream implements StreamInterface {
  protected readonly readable?: Readable;
  protected readonly writable?: Writable;
  protected closed = false;
  protected eofReached = false;
  protected blocking = true;
  protected timedOut = false;
  protected readTimeoutSeconds = 0;
  protected readTimeoutMicros = 0;
  protected chunkSize = 8192;
  protected readBuffer = 0;
  protected writeBuffer = 0;
  protected readonly queue: Buffer[] = [];
  protected position = 0;
  protected readonly uri: string | null;

  constructor(opt: { readable?: Readable; writable?: Writable; uri?: string | null }) {
    this.readable = opt.readable;
    this.writable = opt.writable;
    this.uri = opt.uri ?? null;
    this.readable?.on('data', (chunk) => {
      this.queue.push(Buffer.from(chunk));
    });
    this.readable?.on('end', () => {
      this.eofReached = true;
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readable?.destroy();
    this.writable?.destroy();
  }

  isClosed(): boolean {
    return this.closed;
  }

  getUri(): string | null {
    return this.uri;
  }

  read(length: number): Bytes {
    if (this.closed || !this.isReadable()) return Buffer.alloc(0);
    if (this.queue.length === 0) return Buffer.alloc(0);

    const wanted = length <= 0 ? Number.MAX_SAFE_INTEGER : length;
    let size = 0;
    const chunks: Buffer[] = [];
    while (this.queue.length > 0 && size < wanted) {
      const first = this.queue[0];
      if (size + first.length <= wanted) {
        this.queue.shift();
        chunks.push(first);
        size += first.length;
      } else {
        const delta = wanted - size;
        chunks.push(first.subarray(0, delta));
        this.queue[0] = first.subarray(delta);
        size += delta;
      }
    }
    const out = Buffer.concat(chunks);
    this.position += out.length;
    return out;
  }

  write(data: Bytes): number {
    if (this.closed || !this.isWritable()) return 0;
    const bytes = toBuffer(data);
    if (bytes.length === 0) return 0;
    const ok = this.writable!.write(bytes);
    if (!ok) {
      this.timedOut = true;
    }
    return bytes.length;
  }

  eof(): boolean {
    return this.eofReached && this.queue.length === 0;
  }

  flush(): void {
    if (!this.isWritable() || this.closed) return;
    this.writable!.emit('drain');
  }

  seek(_offset: number, _whence = 0): number {
    return -1;
  }

  tell(): number {
    return this.closed ? 0 : this.position;
  }

  getStat(): StatInfo | null {
    return null;
  }

  isReadable(): boolean {
    return Boolean(this.readable);
  }

  isWritable(): boolean {
    return Boolean(this.writable);
  }

  isSeekable(): boolean {
    return false;
  }

  isBinary(): boolean {
    return true;
  }

  isTimedOut(): boolean {
    return this.timedOut;
  }

  isBlocking(): boolean {
    return this.blocking;
  }

  getUnreadBytes(): number {
    return this.queue.reduce((sum, x) => sum + x.length, 0);
  }

  isReadableForSelect(): boolean {
    return this.isReadable() && !this.closed && this.getUnreadBytes() > 0;
  }

  isWritableForSelect(): boolean {
    return this.isWritable() && !this.closed;
  }

  isExceptForSelect(): boolean {
    return false;
  }

  setBlocking(blocking: boolean): void {
    this.blocking = blocking;
  }

  setReadTimeout(seconds: number, microseconds = 0): void {
    this.readTimeoutSeconds = seconds;
    this.readTimeoutMicros = microseconds;
  }

  setChunkSize(size: number): void {
    this.chunkSize = size;
  }

  setReadBuffer(size: number): void {
    this.readBuffer = size;
  }

  setWriteBuffer(size: number): void {
    this.writeBuffer = size;
  }

  getReadTimeoutSeconds(): number {
    return this.readTimeoutSeconds;
  }

  getReadTimeoutMicroseconds(): number {
    return this.readTimeoutMicros;
  }

  getChunkSize(): number {
    return this.chunkSize;
  }

  getReadBuffer(): number {
    return this.readBuffer;
  }

  getWriteBuffer(): number {
    return this.writeBuffer;
  }

  supportsLock(): boolean {
    return false;
  }

  lock(_operation: LockOperation): boolean {
    return false;
  }

  unlock(): boolean {
    return false;
  }

  isTty(): boolean {
    return false;
  }

  isLocal(): boolean {
    return true;
  }
}
