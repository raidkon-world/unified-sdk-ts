import crypto from 'node:crypto';
import { EntityInfo as FsEntityInfo, Fs } from '../fs/backend.js';
import { DirOption, HashOption, OpenOption, ReadOption, WriteOption } from '../fs/options.js';
import { StreamInterface } from '../stream/index.js';
import { ChildType } from './binary.js';
import { parseClustersBlock } from './clusters.js';
import { ContentStream } from './contentStream.js';
import {
  findChildByName,
  listChildren,
  type ChildRecord,
} from './directory.js';
import { FreeRangeList } from './freelist.js';
import { parseSuperblock, type Superblock } from './format.js';
import { asReader, BufferImage } from './image.js';
import { ImageMutator } from './mutator.js';
import { ImagePacker, type RegistryFiles } from './packer.js';
import { basename, dirname, fromInternal, normInternal, toInternal } from './paths.js';
import { readPayloadRange, readPayloadString, readSymlinkTarget } from './pages.js';
import { initPathHash } from './pathIndex.js';
import {
  isDirEntry,
  isSymlinkEntry,
  resolvePathWithTrust,
  type ResolvedEntry,
} from './resolver.js';

class UfsrEntityInfo implements FsEntityInfo {
  constructor(
    private readonly existsFlag: boolean,
    private readonly file: boolean,
    private readonly dir: boolean,
    private readonly link: boolean,
    private readonly size: number | null,
    private readonly mode: number | null,
    private readonly inode: number | null,
    private readonly linkTarget: string | null,
  ) {}

  exists(): boolean { return this.existsFlag; }
  isFile(): boolean { return this.file; }
  isDir(): boolean { return this.dir; }
  isLink(): boolean { return this.link; }
  getSize(): number | null { return this.size; }
  getMode(): number | null { return this.mode; }
  getInode(): number | null { return this.inode; }
  getLinkTarget(): string | null { return this.linkTarget; }
}

export class UfsrFs implements Fs {
  static readonly PACK_MOUNT = '/container/app';

  private superblock!: Superblock;
  private clusters!: ReturnType<typeof parseClustersBlock>;
  private indexTrusted = true;

  static fromFile(path: string, mount = UfsrFs.PACK_MOUNT, allowWrite = false): UfsrFs {
    return new UfsrFs(BufferImage.fromFile(path, allowWrite), mount, allowWrite);
  }

  static fromBuffer(data: Buffer, mount = UfsrFs.PACK_MOUNT, allowWrite = false, imagePath = ''): UfsrFs {
    return new UfsrFs(BufferImage.fromBuffer(data, imagePath, allowWrite), mount, allowWrite);
  }

  constructor(
    private readonly image: BufferImage,
    private readonly mountPath: string,
    private readonly allowWrite: boolean,
  ) {
    this.reloadLayout();
  }

  private reloadLayout(): void {
    this.image.refreshSize();
    const buf = this.image.readBuffer(0, this.image.size());
    this.superblock = parseSuperblock(buf);
    this.clusters = parseClustersBlock(buf.subarray(56, 56 + this.superblock.clustersLength));
  }

  getRootDir(): string { return this.mountPath; }

  isOwn(path: string): boolean {
    const mount = this.mountPath.replace(/\/$/, '');
    return path === mount || path.startsWith(`${mount}/`);
  }

  private toCanonical(path: string): string | null {
    if (this.isOwn(path)) return path;
    if (path.startsWith('/')) return null;
    return fromInternal(this.mountPath, path);
  }

  private resolveInternal(canonicalPath: string): string | null {
    return toInternal(this.mountPath, canonicalPath);
  }

  private reader() {
    return asReader(this.image);
  }

  private resolveEntry(internalPath: string): ResolvedEntry | null {
    const [entry, trusted] = resolvePathWithTrust(
      this.image,
      this.superblock,
      this.clusters,
      normInternal(internalPath),
      this.indexTrusted,
      this.allowWrite,
    );
    this.indexTrusted = trusted;
    return entry;
  }

  private entryToInfo(entry: ResolvedEntry | null): UfsrEntityInfo {
    if (!entry) {
      return new UfsrEntityInfo(false, false, false, false, null, null, null, null);
    }
    if (entry.internalPath === '' || isDirEntry(entry)) {
      if (entry.internalPath === '') {
        return new UfsrEntityInfo(true, false, true, false, null, entry.mode, entry.contentOffset, null);
      }
    }
    const isDir = isDirEntry(entry);
    const isFile = entry.type === ChildType.File;
    const isLink = isSymlinkEntry(entry);
    let linkTarget: string | null = entry.symlinkTarget;
    if (isLink && !linkTarget) {
      linkTarget = readSymlinkTarget(this.reader(), this.clusters, entry.contentOffset, entry.size);
    }
    return new UfsrEntityInfo(true, isFile, isDir, isLink, entry.size, entry.mode, entry.childOffset, linkTarget);
  }

  entities(path: string): string[] {
    const canonical = this.toCanonical(path);
    if (!canonical) return [];
    const internal = this.resolveInternal(canonical);
    if (internal === null) return [];
    const entry = this.resolveEntry(internal);
    if (!entry || !isDirEntry(entry)) return [];
    return listChildren(this.reader(), entry.contentOffset, this.clusters)
      .map((e) => fromInternal(this.mountPath, internal === '' ? e.name : `${internal}/${e.name}`));
  }

  clearCache(_path?: string): void {}

  getInfo(path: string): FsEntityInfo {
    const canonical = this.toCanonical(path);
    if (!canonical) return this.entryToInfo(null);
    const internal = this.resolveInternal(canonical);
    if (internal === null) return this.entryToInfo(null);
    return this.entryToInfo(this.resolveEntry(internal));
  }

  getContent(path: string, option?: ReadOption): string | null {
    const info = this.getInfo(path);
    if (!info.exists() || info.isDir()) return null;
    const canonical = this.toCanonical(path);
    if (!canonical) return null;
    const internal = this.resolveInternal(canonical);
    if (internal === null) return null;
    const entry = this.resolveEntry(internal);
    if (!entry || isDirEntry(entry)) return null;
    if (isSymlinkEntry(entry)) {
      const target = readSymlinkTarget(this.reader(), this.clusters, entry.contentOffset, entry.size);
      return this.getContent(fromInternal(this.mountPath, target), option);
    }
    const offset = option?.offset ?? 0;
    const length = option?.length ?? undefined;
    return readPayloadString(
      this.reader(),
      this.clusters,
      entry.contentOffset,
      entry.size,
      offset,
      length === null ? undefined : length,
    );
  }

  private afterMutation(mutator: ImageMutator): void {
    this.superblock = mutator.superblockState();
    this.clusters = mutator.clustersState();
    this.indexTrusted = true;
    this.reloadLayout();
  }

  private ensureParentDirs(internal: string): boolean {
    const parent = dirname(internal);
    if (parent && this.resolveEntry(parent) === null) {
      if (!this.ensureParentDirs(parent)) return false;
      const mutator = new ImageMutator(this.image, this.superblock, this.clusters);
      mutator.createEntry(parent, ChildType.Dir, 0o755, 0, 0, Buffer.alloc(0));
      this.afterMutation(mutator);
    }
    return true;
  }

  private putContentInternal(internal: string, payload: Buffer): number | null {
    const mutator = new ImageMutator(this.image, this.superblock, this.clusters);
    const entry = this.resolveEntry(internal);
    if (entry === null) {
      if (!this.ensureParentDirs(internal)) return null;
      mutator.createEntry(internal, ChildType.File, 0o644, 0, 0, payload);
    } else {
      mutator.rewriteFile(internal, entry, payload);
    }
    this.afterMutation(mutator);
    return payload.length;
  }

  putContent(path: string, data: string, _option?: WriteOption): number | null {
    if (!this.allowWrite) return null;
    const canonical = this.toCanonical(path);
    if (!canonical) return null;
    const internal = this.resolveInternal(canonical);
    if (internal === null) return null;
    return this.putContentInternal(internal, Buffer.from(data, 'utf8'));
  }

  open(path: string, mode: string, _option?: OpenOption): StreamInterface | null {
    const canonical = this.toCanonical(path);
    if (!canonical) return null;
    const internal = this.resolveInternal(canonical);
    if (internal === null) return null;
    const entry = this.resolveEntry(internal);
    if (entry && isDirEntry(entry)) return null;

    const persist = this.allowWrite && /[wa+]/.test(mode)
      ? (buf: Buffer) => this.putContent(path, buf.toString('utf8')) !== null
      : undefined;

    if (!entry) {
      if (!persist || !mode.includes('w')) return null;
      return new ContentStream(Buffer.alloc(0), `ufsr://${internal}`, persist);
    }

    if (isSymlinkEntry(entry)) {
      const target = readSymlinkTarget(this.reader(), this.clusters, entry.contentOffset, entry.size);
      return this.open(fromInternal(this.mountPath, target), mode, _option);
    }

    const payload = readPayloadRange(this.reader(), this.clusters, entry.contentOffset, entry.size);
    return new ContentStream(payload, `ufsr://${internal}`, persist);
  }

  hash(path: string, algorithm: string, option?: HashOption): string | null {
    const content = this.getContent(path, option);
    if (content === null) return null;
    return crypto.createHash(algorithm).update(content).digest('hex');
  }

  private mutateAttr(
    path: string,
    opts: { mode?: number; uid?: number; gid?: number; mtime?: number; atime?: number },
  ): boolean | null {
    if (!this.allowWrite) return null;
    const entry = this.resolveEntry(this.resolveInternal(this.toCanonical(path) ?? '') ?? '');
    if (!entry || entry.childOffset === 0) return null;
    const mutator = new ImageMutator(this.image, this.superblock, this.clusters);
    mutator.mutateMetadata(entry, opts);
    this.afterMutation(mutator);
    return true;
  }

  setChmod(path: string, permissions: number): boolean | null {
    return this.mutateAttr(path, { mode: permissions & 0o7777 });
  }

  setChown(path: string, user: number | string): boolean | null {
    if (!this.allowWrite) return null;
    if (typeof user !== 'number') return false;
    return this.mutateAttr(path, { uid: user });
  }

  setChgrp(path: string, group: number | string): boolean | null {
    if (!this.allowWrite) return null;
    if (typeof group !== 'number') return false;
    return this.mutateAttr(path, { gid: group });
  }

  touch(path: string, mtime?: number, atime?: number): boolean | null {
    if (!this.allowWrite) return null;
    const canonical = this.toCanonical(path);
    if (!canonical) return null;
    const internal = this.resolveInternal(canonical);
    if (internal === null) return null;
    const now = Math.floor(Date.now() / 1000);
    const m = mtime ?? now;
    const a = atime ?? m;
    if (this.resolveEntry(internal) === null) {
      if (!this.ensureParentDirs(internal)) return false;
      if (this.putContentInternal(internal, Buffer.alloc(0)) === null) return false;
    }
    return this.mutateAttr(path, { mtime: m, atime: a });
  }

  unlink(path: string): boolean | null {
    if (!this.allowWrite) return null;
    const canonical = this.toCanonical(path);
    if (!canonical) return null;
    const internal = this.resolveInternal(canonical);
    if (internal === null) return null;
    const entry = this.resolveEntry(internal);
    if (!entry || isDirEntry(entry)) return null;
    const mutator = new ImageMutator(this.image, this.superblock, this.clusters);
    try {
      mutator.deleteEntry(internal, entry);
      this.afterMutation(mutator);
      return true;
    } catch {
      return false;
    }
  }

  mkdir(path: string, option?: DirOption): boolean | null {
    if (!this.allowWrite) return null;
    const canonical = this.toCanonical(path);
    if (!canonical) return null;
    const internal = this.resolveInternal(canonical);
    if (internal === null) return null;
    const mutator = new ImageMutator(this.image, this.superblock, this.clusters);
    try {
      mutator.ensureDirectory(internal, (option?.mode ?? 0o755) & 0o7777, 0, 0, option?.recursive ?? false);
      this.afterMutation(mutator);
      return this.resolveEntry(internal) !== null;
    } catch {
      return false;
    }
  }

  rmdir(path: string): boolean | null {
    if (!this.allowWrite) return null;
    const canonical = this.toCanonical(path);
    if (!canonical) return null;
    const internal = this.resolveInternal(canonical);
    if (internal === null || internal === '') return null;
    const entry = this.resolveEntry(internal);
    if (!entry || !isDirEntry(entry)) return null;
    const mutator = new ImageMutator(this.image, this.superblock, this.clusters);
    try {
      mutator.deleteEntry(internal, entry);
      this.afterMutation(mutator);
      return true;
    } catch {
      return false;
    }
  }

  renameTo(path: string, destination: string): boolean | null {
    if (!this.allowWrite) return null;
    const content = this.getContent(path);
    if (content === null && this.resolveEntry(this.resolveInternal(this.toCanonical(path) ?? '') ?? '') === null) {
      return null;
    }
    if (this.unlink(destination) === false) return false;
    if (this.putContent(destination, content ?? '') === null) return false;
    return this.unlink(path) === true;
  }

  copyTo(path: string, destination: string): boolean | null {
    if (!this.allowWrite) return null;
    const entry = this.resolveEntry(this.resolveInternal(this.toCanonical(path) ?? '') ?? '');
    if (!entry) return null;
    if (isDirEntry(entry)) return this.mkdir(destination, { recursive: false });
    const content = this.getContent(path);
    return this.putContent(destination, content ?? '') !== null;
  }

  linkTo(_path: string, _link: string): boolean | null { return false; }

  symlinkTo(path: string, target: string): boolean | null {
    if (!this.allowWrite || !target) return target ? null : false;
    const canonical = this.toCanonical(path);
    if (!canonical) return null;
    const internal = this.resolveInternal(canonical);
    if (internal === null || this.resolveEntry(internal) !== null) return false;
    if (!this.ensureParentDirs(internal)) return false;
    const mutator = new ImageMutator(this.image, this.superblock, this.clusters);
    try {
      mutator.createEntry(internal, ChildType.Symlink, 0o777, 0, 0, Buffer.from(target, 'utf8'));
      this.afterMutation(mutator);
      return true;
    } catch {
      return false;
    }
  }

  realpath(path: string): string | null {
    const canonical = this.toCanonical(path);
    if (!canonical) return null;
    const internal = this.resolveInternal(canonical);
    if (internal === null) return null;
    const entry = this.resolveEntry(internal);
    if (!entry) return null;
    if (isSymlinkEntry(entry)) {
      const target = readSymlinkTarget(this.reader(), this.clusters, entry.contentOffset, entry.size);
      return this.realpath(fromInternal(this.mountPath, target));
    }
    return canonical;
  }

  isUpload(_path: string): boolean { return false; }
  moveUpload(_from: string, _to: string): boolean { return false; }

  diskFreeSpace(_path?: string): number | false {
    try {
      return FreeRangeList.totalFreeBytes(this.image, this.clusters, this.superblock);
    } catch {
      return false;
    }
  }

  diskTotalSpace(_path?: string): number | false { return this.superblock.size; }
  isBuffering(): boolean { return false; }
  startBuffering(): void {}
  stopBuffering(): void {}

  initRegistryFiles(registry: RegistryFiles): void {
    if (!this.allowWrite) throw new Error('UfsrFs is read-only');
    this.superblock = ImagePacker.pack(this.image, registry);
    this.indexTrusted = true;
    this.reloadLayout();
  }

  getImagePath(): string { return this.image.path(); }

  findChild(dirInternal: string, name: string): ChildRecord | null {
    const entry = this.resolveEntry(normInternal(dirInternal));
    const dirOffset = !entry || isDirEntry(entry) ? (entry?.contentOffset ?? this.superblock.rootPageOffset) : -1;
    if (dirOffset < 0) return null;
    return findChildByName(this.reader(), dirOffset, this.clusters, name);
  }
}

export { initPathHash };
export type { Image } from './image.js';
