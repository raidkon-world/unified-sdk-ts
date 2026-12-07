import { Bytes, LockOperation, StatInfo, StreamInterface } from './types.js';

export interface ProxyHooks {
  onRead?: (data: Bytes) => Bytes;
  onWrite?: (data: Bytes) => Bytes;
}

export class ProxyStream implements StreamInterface {
  constructor(
    protected readonly inner: StreamInterface,
    protected readonly hooks: ProxyHooks = {},
  ) {}

  close(): void { this.inner.close(); }
  isClosed(): boolean { return this.inner.isClosed(); }
  getUri(): string | null { return this.inner.getUri(); }

  read(length: number): Bytes {
    const data = this.inner.read(length);
    return this.hooks.onRead ? this.hooks.onRead(data) : data;
  }

  write(data: Bytes): number {
    const payload = this.hooks.onWrite ? this.hooks.onWrite(data) : data;
    return this.inner.write(payload);
  }

  eof(): boolean { return this.inner.eof(); }
  flush(): void { this.inner.flush(); }
  seek(offset: number, whence?: number): number { return this.inner.seek(offset, whence); }
  tell(): number { return this.inner.tell(); }
  getStat(): StatInfo | null { return this.inner.getStat(); }
  isReadable(): boolean { return this.inner.isReadable(); }
  isWritable(): boolean { return this.inner.isWritable(); }
  isSeekable(): boolean { return this.inner.isSeekable(); }
  isBinary(): boolean { return this.inner.isBinary(); }
  isTimedOut(): boolean { return this.inner.isTimedOut(); }
  isBlocking(): boolean { return this.inner.isBlocking(); }
  getUnreadBytes(): number { return this.inner.getUnreadBytes(); }
  isReadableForSelect(): boolean { return this.inner.isReadableForSelect(); }
  isWritableForSelect(): boolean { return this.inner.isWritableForSelect(); }
  isExceptForSelect(): boolean { return this.inner.isExceptForSelect(); }
  setBlocking(blocking: boolean): void { this.inner.setBlocking(blocking); }
  setReadTimeout(seconds: number, microseconds?: number): void { this.inner.setReadTimeout(seconds, microseconds); }
  setChunkSize(size: number): void { this.inner.setChunkSize(size); }
  setReadBuffer(size: number): void { this.inner.setReadBuffer(size); }
  setWriteBuffer(size: number): void { this.inner.setWriteBuffer(size); }
  getReadTimeoutSeconds(): number { return this.inner.getReadTimeoutSeconds(); }
  getReadTimeoutMicroseconds(): number { return this.inner.getReadTimeoutMicroseconds(); }
  getChunkSize(): number { return this.inner.getChunkSize(); }
  getReadBuffer(): number { return this.inner.getReadBuffer(); }
  getWriteBuffer(): number { return this.inner.getWriteBuffer(); }
  supportsLock(): boolean { return this.inner.supportsLock(); }
  lock(operation: LockOperation): boolean { return this.inner.lock(operation); }
  unlock(): boolean { return this.inner.unlock(); }
  isTty(): boolean { return this.inner.isTty(); }
  isLocal(): boolean { return this.inner.isLocal(); }
}
