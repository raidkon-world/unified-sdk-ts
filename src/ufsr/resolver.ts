import { ChildType } from './binary.js';
import type { ClustersBlock } from './clusters.js';
import {
  findChildByName,
  type ChildRecord,
} from './directory.js';
import type { Superblock } from './format.js';
import { withIndexPageOffset, writeSuperblock } from './format.js';
import type { Image } from './image.js';
import { hydrateChildFromIndex, pathHashSync, readIndexHeader, readIndexRecord } from './pathIndex.js';
import { basename, joinInternal, normInternal } from './paths.js';

export interface ResolvedEntry {
  internalPath: string;
  type: ChildType;
  mode: number;
  uid: number;
  gid: number;
  atime: number;
  mtime: number;
  ctime: number;
  size: number;
  contentOffset: number;
  parentPageOffset: number;
  childOffset: number;
  symlinkTarget: string | null;
}

function imageReader(image: Image) {
  return {
    read: (offset: number, length: number) => Buffer.from(image.read(offset, length), 'binary'),
    size: () => image.size(),
  };
}

export function resolvedEntryRoot(rootPageOffset: number): ResolvedEntry {
  const now = Math.floor(Date.now() / 1000);
  return {
    internalPath: '',
    type: ChildType.Dir,
    mode: 0o755,
    uid: 0,
    gid: 0,
    atime: now,
    mtime: now,
    ctime: now,
    size: 0,
    contentOffset: rootPageOffset,
    parentPageOffset: rootPageOffset,
    childOffset: 0,
    symlinkTarget: null,
  };
}

export function resolvedEntryFromChild(
  internalPath: string,
  child: ChildRecord,
  parentPageOffset: number,
): ResolvedEntry {
  return {
    internalPath,
    type: child.type,
    mode: child.mode,
    uid: child.uid,
    gid: child.gid,
    atime: child.atime,
    mtime: child.lastUpdateAt,
    ctime: child.ctime,
    size: child.size,
    contentOffset: child.contentOffset,
    parentPageOffset,
    childOffset: child.offset,
    symlinkTarget: null,
  };
}

export function isDirEntry(entry: ResolvedEntry): boolean {
  return entry.type === ChildType.Dir;
}

export function isFileEntry(entry: ResolvedEntry): boolean {
  return entry.type === ChildType.File;
}

export function isSymlinkEntry(entry: ResolvedEntry): boolean {
  return entry.type === ChildType.Symlink;
}

export function resolvePath(
  image: Image,
  superblock: Superblock,
  clusters: ClustersBlock,
  internalPath: string,
  indexTrusted: boolean,
  allowWrite: boolean,
): ResolvedEntry | null {
  const [entry] = resolvePathWithTrust(image, superblock, clusters, internalPath, indexTrusted, allowWrite);
  return entry;
}

export function resolvePathWithTrust(
  image: Image,
  superblock: Superblock,
  clusters: ClustersBlock,
  internalPath: string,
  indexTrusted: boolean,
  allowWrite: boolean,
): [ResolvedEntry | null, boolean] {
  const norm = normInternal(internalPath);
  if (norm === '') return [resolvedEntryRoot(superblock.rootPageOffset), indexTrusted];

  if (indexTrusted && superblock.indexPageOffset !== 0) {
    const viaIndex = resolveViaIndex(image, superblock, clusters, norm);
    if (viaIndex !== null) return [viaIndex, indexTrusted];
    if (allowWrite && superblock.indexPageOffset !== 0) {
      writeSuperblock(image, withIndexPageOffset(superblock, 0));
    }
    return [resolveViaTree(image, superblock, clusters, norm), false];
  }

  return [resolveViaTree(image, superblock, clusters, norm), indexTrusted];
}

function resolveViaIndex(
  image: Image,
  superblock: Superblock,
  clusters: ClustersBlock,
  internalPath: string,
): ResolvedEntry | null {
  const reader = imageReader(image);
  const header = readIndexHeader(reader, superblock.indexPageOffset, clusters);
  const hash = pathHashSync(internalPath, header.pathHashSeed);
  if (hash < header.minHash || hash > header.maxHash) return null;
  let lo = 0;
  let hi = header.bucketCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const bucketOffset = header.bucketTableOffset + 36 + mid * 16;
    const bucketHash = reader.read(bucketOffset, 8).readBigUInt64LE(0);
    if (bucketHash === hash) {
      const recordOffset = Number(reader.read(bucketOffset + 8, 8).readBigUInt64LE(0));
      const record = readIndexRecord(reader, recordOffset);
      if (record.path !== internalPath || record.hash !== hash) return null;
      const child = hydrateChildFromIndex(reader, record, clusters);
      if (!child || child.deleted || child.name !== basename(internalPath)) return null;
      return resolvedEntryFromChild(internalPath, child, record.parentOffset);
    }
    if (bucketHash < hash) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

function resolveViaTree(
  image: Image,
  superblock: Superblock,
  clusters: ClustersBlock,
  internalPath: string,
): ResolvedEntry | null {
  const reader = imageReader(image);
  const segments = internalPath.split('/').filter(Boolean);
  let dirOffset = superblock.rootPageOffset;
  let currentPath = '';
  for (let i = 0; i < segments.length; i++) {
    const child = findChildByName(reader, dirOffset, clusters, segments[i]);
    if (!child || child.deleted) return null;
    currentPath = joinInternal(currentPath, segments[i]);
    if (i === segments.length - 1) return resolvedEntryFromChild(currentPath, child, dirOffset);
    if (child.type !== ChildType.Dir) return null;
    dirOffset = child.contentOffset;
  }
  return null;
}
