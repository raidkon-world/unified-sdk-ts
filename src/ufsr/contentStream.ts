import { Bytes, LockOperation, StatInfo, StreamInterface } from '../stream/types.js';

class BufferStat implements StatInfo {
  constructor(private readonly size: number) {}
  getSize(): number { return this.size; }
}

export class ContentStream implements StreamInterface {
  private closed = false;
  private position = 0;
  private readonly buffer: Buffer;

  constructor(
    data: Buffer,
    private readonly uri: string | null,
    private readonly onPersist?: (data: Buffer) => void,
  ) {
    this.buffer = Buffer.from(data);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.onPersist?.(this.buffer);
  }

  isClosed(): boolean { return this.closed; }
  getUri(): string | null { return this.uri; }

  read(length: number): Bytes {
    if (this.closed) return Buffer.alloc(0);
    const wanted = length <= 0 ? this.buffer.length - this.position : length;
    const slice = this.buffer.subarray(this.position, this.position + wanted);
    this.position += slice.length;
    return slice;
  }

  write(data: Bytes): number {
    if (this.closed || !this.onPersist) return 0;
    const chunk = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data);
    chunk.copy(this.buffer, this.position);
    this.position += chunk.length;
    return chunk.length;
  }

  eof(): boolean { return this.position >= this.buffer.length; }
  flush(): void {}
  seek(offset: number, whence = 0): number {
    if (this.closed) return -1;
    if (whence === 1) this.position += offset;
    else if (whence === 2) this.position = this.buffer.length + offset;
    else this.position = offset;
    this.position = Math.max(0, Math.min(this.position, this.buffer.length));
    return this.position;
  }
  tell(): number { return this.closed ? 0 : this.position; }
  getStat(): StatInfo | null { return new BufferStat(this.buffer.length); }
  isReadable(): boolean { return !this.closed; }
  isWritable(): boolean { return Boolean(this.onPersist) && !this.closed; }
  isSeekable(): boolean { return true; }
  isBinary(): boolean { return true; }
  isTimedOut(): boolean { return false; }
  isBlocking(): boolean { return true; }
  getUnreadBytes(): number { return Math.max(0, this.buffer.length - this.position); }
  isReadableForSelect(): boolean { return this.getUnreadBytes() > 0; }
  isWritableForSelect(): boolean { return this.isWritable(); }
  isExceptForSelect(): boolean { return false; }
  setBlocking(_blocking: boolean): void {}
  setReadTimeout(_seconds: number, _microseconds = 0): void {}
  setChunkSize(_size: number): void {}
  setReadBuffer(_size: number): void {}
  setWriteBuffer(_size: number): void {}
  getReadTimeoutSeconds(): number { return 0; }
  getReadTimeoutMicroseconds(): number { return 0; }
  getChunkSize(): number { return 8192; }
  getReadBuffer(): number { return 0; }
  getWriteBuffer(): number { return 0; }
  supportsLock(): boolean { return false; }
  lock(_operation: LockOperation): boolean { return false; }
  unlock(): boolean { return false; }
  isTty(): boolean { return false; }
  isLocal(): boolean { return true; }
}
