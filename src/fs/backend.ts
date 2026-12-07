import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { NodeStream, StreamInterface } from '../stream/index.js';
import { DirOption, HashOption, OpenOption, ReadOption, WriteOption } from './options.js';

export interface StatInfo {
  getSize(): number;
}

export interface EntityInfo {
  exists(): boolean;
  isFile(): boolean;
  isDir(): boolean;
  isLink(): boolean;
  getSize(): number | null;
}

export interface Fs {
  getRootDir(): string;
  isOwn(path: string): boolean;
  entities(path: string): string[];
  clearCache(path?: string): void;
  getInfo(path: string): EntityInfo;
  getContent(path: string, option?: ReadOption): string | null;
  putContent(path: string, data: string, option?: WriteOption): number | null;
  open(path: string, mode: string, option?: OpenOption): StreamInterface | null;
  hash(path: string, algorithm: string, option?: HashOption): string | null;
  setChmod(path: string, permissions: number): boolean | null;
  setChown(path: string, user: number | string): boolean | null;
  setChgrp(path: string, group: number | string): boolean | null;
  touch(path: string, mtime?: number, atime?: number): boolean | null;
  unlink(path: string): boolean | null;
  mkdir(path: string, option?: DirOption): boolean | null;
  rmdir(path: string): boolean | null;
  renameTo(path: string, destination: string): boolean | null;
  copyTo(path: string, destination: string): boolean | null;
  linkTo(path: string, link: string): boolean | null;
  symlinkTo(path: string, target: string): boolean | null;
  realpath(path: string): string | null;
}

class NativeEntityInfo implements EntityInfo {
  constructor(private readonly stat: fs.Stats | null, private readonly lstat: fs.Stats | null) {}
  exists(): boolean { return this.stat !== null || this.lstat !== null; }
  isFile(): boolean { return this.stat?.isFile() ?? false; }
  isDir(): boolean { return this.stat?.isDirectory() ?? false; }
  isLink(): boolean { return this.lstat?.isSymbolicLink() ?? false; }
  getSize(): number | null { return this.stat?.size ?? null; }
}

export class NativeFs implements Fs {
  constructor(private readonly rootDir: string = '/') {}

  getRootDir(): string {
    return this.rootDir;
  }

  isOwn(targetPath: string): boolean {
    return targetPath.startsWith(this.rootDir);
  }

  private absolute(targetPath: string): string {
    return path.resolve(this.rootDir, targetPath.replace(/^\/+/, ''));
  }

  entities(targetPath: string): string[] {
    try {
      return fs.readdirSync(this.absolute(targetPath)).map((entry) => path.join(targetPath, entry));
    } catch {
      return [];
    }
  }

  clearCache(_path?: string): void {}

  getInfo(targetPath: string): EntityInfo {
    const abs = this.absolute(targetPath);
    let stat: fs.Stats | null = null;
    let lstat: fs.Stats | null = null;
    try { stat = fs.statSync(abs); } catch {}
    try { lstat = fs.lstatSync(abs); } catch {}
    return new NativeEntityInfo(stat, lstat);
  }

  getContent(targetPath: string, option?: ReadOption): string | null {
    try {
      const raw = fs.readFileSync(this.absolute(targetPath));
      const offset = option?.offset ?? 0;
      const length = option?.length ?? undefined;
      return raw.subarray(offset, length ? offset + length : undefined).toString();
    } catch {
      return null;
    }
  }

  putContent(targetPath: string, data: string, option?: WriteOption): number | null {
    try {
      const abs = this.absolute(targetPath);
      if (option?.createParents) {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
      }
      if (option?.mode === 1) fs.appendFileSync(abs, data);
      else fs.writeFileSync(abs, data);
      return Buffer.byteLength(data);
    } catch {
      return null;
    }
  }

  open(targetPath: string, mode: string, _option?: OpenOption): StreamInterface | null {
    try {
      if (mode.includes('r')) {
        const rs = fs.createReadStream(this.absolute(targetPath), { flags: mode });
        return new NodeStream({ readable: rs, uri: targetPath });
      }
      const ws = fs.createWriteStream(this.absolute(targetPath), { flags: mode as 'w' });
      return new NodeStream({ writable: ws, uri: targetPath });
    } catch {
      return null;
    }
  }

  hash(targetPath: string, algorithm: string, _option?: HashOption): string | null {
    try {
      const content = fs.readFileSync(this.absolute(targetPath));
      return crypto.createHash(algorithm).update(content).digest('hex');
    } catch {
      return null;
    }
  }

  setChmod(targetPath: string, permissions: number): boolean | null {
    try { fs.chmodSync(this.absolute(targetPath), permissions); return true; } catch { return null; }
  }

  setChown(targetPath: string, user: number | string): boolean | null {
    if (typeof user !== 'number') return false;
    try {
      const stat = fs.statSync(this.absolute(targetPath));
      fs.chownSync(this.absolute(targetPath), user, stat.gid);
      return true;
    } catch { return null; }
  }

  setChgrp(targetPath: string, group: number | string): boolean | null {
    if (typeof group !== 'number') return false;
    try {
      const stat = fs.statSync(this.absolute(targetPath));
      fs.chownSync(this.absolute(targetPath), stat.uid, group);
      return true;
    } catch { return null; }
  }

  touch(targetPath: string, mtime?: number, atime?: number): boolean | null {
    try {
      const now = Date.now() / 1000;
      fs.utimesSync(this.absolute(targetPath), atime ?? now, mtime ?? now);
      return true;
    } catch {
      return null;
    }
  }

  unlink(targetPath: string): boolean | null {
    try { fs.unlinkSync(this.absolute(targetPath)); return true; } catch { return null; }
  }

  mkdir(targetPath: string, option?: DirOption): boolean | null {
    try {
      fs.mkdirSync(this.absolute(targetPath), { recursive: option?.recursive ?? true, mode: option?.mode });
      return true;
    } catch {
      return null;
    }
  }

  rmdir(targetPath: string): boolean | null {
    try { fs.rmdirSync(this.absolute(targetPath)); return true; } catch { return null; }
  }

  renameTo(source: string, destination: string): boolean | null {
    try { fs.renameSync(this.absolute(source), this.absolute(destination)); return true; } catch { return null; }
  }

  copyTo(source: string, destination: string): boolean | null {
    try { fs.copyFileSync(this.absolute(source), this.absolute(destination)); return true; } catch { return null; }
  }

  linkTo(source: string, link: string): boolean | null {
    try { fs.linkSync(this.absolute(source), this.absolute(link)); return true; } catch { return null; }
  }

  symlinkTo(source: string, target: string): boolean | null {
    try { fs.symlinkSync(target, this.absolute(source)); return true; } catch { return null; }
  }

  realpath(targetPath: string): string | null {
    try { return fs.realpathSync(this.absolute(targetPath)); } catch { return null; }
  }

  isUpload(_path: string): boolean { return false; }
  moveUpload(_from: string, _to: string): boolean { return false; }
  diskFreeSpace(targetPath?: string): number | false {
    try {
      const stat = fs.statfsSync(this.absolute(targetPath ?? '/'));
      return stat.bfree * stat.bsize;
    } catch {
      return false;
    }
  }
  diskTotalSpace(targetPath?: string): number | false {
    try {
      const stat = fs.statfsSync(this.absolute(targetPath ?? '/'));
      return stat.blocks * stat.bsize;
    } catch {
      return false;
    }
  }
}

export async function ensureDir(dirPath: string): Promise<void> {
  await fsp.mkdir(dirPath, { recursive: true });
}
