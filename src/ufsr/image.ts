import fs from 'node:fs';
import path from 'node:path';

const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_UN = 8;

export interface Image {
  path(): string;
  read(offset: number, length: number): string;
  write(offset: number, bytes: string): void;
  size(): number;
  refreshSize(): number;
  truncate(size: number): void;
  sync(): void;
  flock(operation: number): boolean;
}

function imageLockPath(filePath: string): string {
  return `${filePath}.image.lock`;
}

export class BufferImage implements Image {
  private lockHeld = false;

  constructor(private data: Buffer, private readonly filePath = '', private readonly writable = false) {}

  static fromBuffer(data: Buffer, filePath = '', writable = false): BufferImage {
    return new BufferImage(Buffer.from(data), filePath, writable);
  }

  static fromFile(path: string, writable = false): BufferImage {
    const data = fs.readFileSync(path);
    return new BufferImage(data, path, writable);
  }

  path(): string {
    return this.filePath;
  }

  read(offset: number, length: number): string {
    return this.data.subarray(offset, offset + length).toString('binary');
  }

  readBuffer(offset: number, length: number): Buffer {
    return this.data.subarray(offset, offset + length);
  }

  write(offset: number, bytes: string): void {
    const chunk = Buffer.from(bytes, 'binary');
    if (offset + chunk.length > this.data.length) {
      const grown = Buffer.alloc(offset + chunk.length);
      this.data.copy(grown);
      this.data = grown;
    }
    chunk.copy(this.data, offset);
  }

  size(): number {
    return this.data.length;
  }

  refreshSize(): number {
    if (this.filePath) {
      try {
        this.data = fs.readFileSync(this.filePath);
      } catch {
        // keep in-memory buffer when backing file is absent
      }
    }
    return this.data.length;
  }

  truncate(size: number): void {
    if (size > this.data.length) {
      const grown = Buffer.alloc(size);
      this.data.copy(grown);
      this.data = grown;
    } else {
      this.data = this.data.subarray(0, size);
    }
  }

  sync(): void {
    if (this.filePath) fs.writeFileSync(this.filePath, this.data);
  }

  flock(operation: number): boolean {
    if (!this.filePath || !this.writable) return true;
    if (operation === LOCK_UN) {
      if (this.lockHeld) releaseLockFile(imageLockPath(this.filePath));
      this.lockHeld = false;
      return true;
    }
    const exclusive = (operation & LOCK_EX) !== 0;
    const nonBlocking = (operation & LOCK_NB) !== 0;
    if (!exclusive) return true;
    if (this.lockHeld) return true;
    const lockPath = imageLockPath(this.filePath);
    if (tryExclusiveLock(lockPath)) {
      this.lockHeld = true;
      return true;
    }
    if (nonBlocking) return false;
    for (let i = 0; i < 40; i++) {
      sleepMs(Math.min(50 * 2 ** i, 2000));
      if (tryExclusiveLock(lockPath)) {
        this.lockHeld = true;
        return true;
      }
    }
    return false;
  }

  close(): void {
    if (this.filePath) this.flock(LOCK_UN);
  }
}

export function sidecarLockPath(imagePath: string, suffix: string): string {
  return `${imagePath}${suffix}`;
}

export function tryExclusiveLock(lockPath: string): boolean {
  try {
    const fd = fs.openSync(lockPath, 'wx');
    fs.closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

export function releaseLockFile(lockPath: string): void {
  try {
    fs.unlinkSync(lockPath);
  } catch {
    // ignore
  }
}

export function sleepMs(ms: number): void {
  if (ms <= 0) return;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // synchronous backoff for lock retries
  }
}

export function globLockFiles(basePath: string, suffix: string): string[] {
  const dir = path.dirname(basePath);
  const base = path.basename(basePath);
  try {
    return fs.readdirSync(dir)
      .filter((name) => name.startsWith(base) && name.includes(suffix))
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

export { LOCK_EX, LOCK_NB, LOCK_UN };

export type ImageReader = {
  read(offset: number, length: number): Buffer;
  size(): number;
};

export function asReader(image: BufferImage): ImageReader {
  return {
    read: (offset, length) => image.readBuffer(offset, length),
    size: () => image.size(),
  };
}
