import fs from 'node:fs';
import { StreamInterface } from '../stream/index.js';
import { dispatchPath } from './dispatch.js';
import { EntityInfo as BackendEntityInfo } from './backend.js';
import { DirOption, HashOption, IteratorOption, OpenOption, ReadOption, WriteOption } from './options.js';
import { Path } from './path.js';

export class EntityInfo {
  constructor(
    private readonly entity: Entity,
    private readonly backend: BackendEntityInfo | null,
    private readonly stat: fs.Stats | null,
    private readonly lstat: fs.Stats | null,
  ) {}

  static fromBackend(entity: Entity, backend: BackendEntityInfo): EntityInfo {
    let stat: fs.Stats | null = null;
    let lstat: fs.Stats | null = null;
    if (backend.exists()) {
      try { stat = fs.statSync(entity.toString()); } catch {}
      try { lstat = fs.lstatSync(entity.toString()); } catch {}
    }
    return new EntityInfo(entity, backend, stat, lstat);
  }
  getPath(): Path { return this.entity.getPath(); }
  exists(): boolean { return this.backend?.exists() ?? (this.stat !== null || this.lstat !== null); }
  isFile(): boolean { return this.backend?.isFile() ?? (this.stat?.isFile() ?? false); }
  isDir(): boolean { return this.backend?.isDir() ?? (this.stat?.isDirectory() ?? false); }
  isLink(): boolean { return this.backend?.isLink() ?? (this.lstat?.isSymbolicLink() ?? false); }
  isReadable(): boolean { return this.exists(); }
  isWritable(): boolean { return this.exists(); }
  isExecutable(): boolean { return this.exists(); }
  getSize(): number | null { return this.backend?.getSize() ?? (this.stat?.size ?? null); }
  getType(): string | null { return this.isDir() ? 'dir' : this.isFile() ? 'file' : this.isLink() ? 'link' : null; }
  getMimeContentType(): string | null { return null; }
  getModificationTime(): number | null { return this.stat?.mtimeMs ?? null; }
  getAccessTime(): number | null { return this.stat?.atimeMs ?? null; }
  getMetadataChangeTime(): number | null { return this.stat?.ctimeMs ?? null; }
  getPerms(): number | null { return this.stat?.mode ?? null; }
  getOwner(): number | null { return this.stat?.uid ?? null; }
  getGroup(): number | null { return this.stat?.gid ?? null; }
  getInode(): number | null { return this.stat?.ino ?? null; }
  getStat(): fs.Stats | null { return this.stat; }
  getLstat(): fs.Stats | null { return this.lstat; }
  getLinkTarget(): string | null {
    const ufsrTarget = (this.backend as { getLinkTarget?: () => string | null } | null)?.getLinkTarget?.();
    if (ufsrTarget) return ufsrTarget;
    return this.isLink() ? fs.readlinkSync(this.entity.toString()) : null;
  }
  getLinkInfo(): number | null { return this.lstat?.size ?? null; }
}

export class Entity {
  constructor(private readonly pathValue: Path) {}
  toString(): string { return this.pathValue.toString(); }
  getPath(): Path { return this.pathValue; }
  private resolved() { return dispatchPath(this.pathValue.toString()); }
  private fs() { return this.resolved().fs; }
  fsPath(): string { return this.resolved().path; }

  getInfo(): EntityInfo {
    const { fs: backend, path } = this.resolved();
    return EntityInfo.fromBackend(this, backend.getInfo(path));
  }

  getContent(option?: ReadOption): string | null { return this.fs().getContent(this.fsPath(), option); }
  putContent(data: string, option?: WriteOption): number | null { return this.fs().putContent(this.fsPath(), data, option); }
  open(mode: string, option?: OpenOption): StreamInterface | null { return this.fs().open(this.fsPath(), mode, option); }
  exists(): boolean { return this.getInfo().exists(); }
  isFile(): boolean { return this.getInfo().isFile(); }
  isDir(): boolean { return this.getInfo().isDir(); }
  isLink(): boolean { return this.getInfo().isLink(); }
  isReadable(): boolean { return this.getInfo().isReadable(); }
  isWritable(): boolean { return this.getInfo().isWritable(); }
  isExecutable(): boolean { return this.getInfo().isExecutable(); }
  hash(algorithm: string, option?: HashOption): string | null { return this.fs().hash(this.fsPath(), algorithm, option); }
  setChmod(permissions: number): boolean | null { return this.fs().setChmod(this.fsPath(), permissions); }
  setChown(user: number | string): boolean | null { return this.fs().setChown(this.fsPath(), user); }
  setChgrp(group: number | string): boolean | null { return this.fs().setChgrp(this.fsPath(), group); }
  touch(mtime?: number, atime?: number): boolean | null { return this.fs().touch(this.fsPath(), mtime, atime); }
  unlink(): boolean | null { return this.fs().unlink(this.fsPath()); }
  mkdir(option?: DirOption): boolean | null { return this.fs().mkdir(this.fsPath(), option); }
  rmdir(): boolean | null { return this.fs().rmdir(this.fsPath()); }
  renameTo(destination: Entity): boolean | null { return this.fs().renameTo(this.fsPath(), destination.fsPath()); }
  copyTo(destination: Entity): boolean | null { return this.fs().copyTo(this.fsPath(), destination.fsPath()); }
  linkTo(link: Entity): boolean | null { return this.fs().linkTo(this.fsPath(), link.fsPath()); }
  symlinkTo(target: string): boolean | null { return this.fs().symlinkTo(this.fsPath(), target); }
  realpath(): string | null { return this.fs().realpath(this.fsPath()); }

  children(option?: IteratorOption): Entity[] {
    const base = this.fsPath();
    const entries = this.fs().entities(base);
    const out = entries.map((p) => Path.of(p).entity());
    if (option?.skipDotDirs) return out.filter((e) => !/\/\./.test(e.toString()));
    return out;
  }
}
