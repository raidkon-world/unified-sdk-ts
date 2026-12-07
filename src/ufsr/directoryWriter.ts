import { ChildType, PageType, readU64 } from './binary.js';
import type { ClustersBlock } from './clusters.js';
import { listChildren, readDirectoryHeader } from './directory.js';
import type { Superblock } from './format.js';
import type { Image } from './image.js';
import { readPageView } from './pages.js';
import {
  encodeContinuationPage,
  pageHeaderSize,
  writePage,
} from './pageLayout.js';
import { FreeListAllocator, SidecarLocks } from './freelist.js';
import { packU64le } from './wire.js';
import { dirname } from './paths.js';
import { resolvePath, isDirEntry } from './resolver.js';

function imageReader(image: Image) {
  return {
    read: (offset: number, length: number) => Buffer.from(image.read(offset, length), 'binary'),
    size: () => image.size(),
  };
}

export function endOffsetFieldAbs(image: Image, clusters: ClustersBlock, parentPageOffset: number): number {
  const header = readDirectoryHeader(imageReader(image), parentPageOffset, clusters);
  const page = readPageView(imageReader(image), parentPageOffset, clusters);
  const parentPathSize = Buffer.byteLength(header.parentPath, 'utf8');
  return page.contentOffset + 8 + parentPathSize;
}

export function reserveChild(
  image: Image,
  clusters: ClustersBlock,
  superblock: Superblock,
  parentPageOffset: number,
  childSize: number,
): number {
  if (!SidecarLocks.acquireDirentLock(image, parentPageOffset)) {
    throw new Error('dirent lock failed');
  }
  try {
    const field = endOffsetFieldAbs(image, clusters, parentPageOffset);
    const endOffset = Number(readU64(Buffer.from(image.read(field, 8), 'binary'), 0));
    const childOffset = endOffset;
    const newEnd = endOffset + childSize;
    ensureChildrenCapacity(image, clusters, superblock, parentPageOffset, newEnd);
    image.write(field, packU64le(newEnd).toString('binary'));
    return childOffset;
  } finally {
    SidecarLocks.releaseDirentLock(image, parentPageOffset);
  }
}

export function ensureChildrenCapacity(
  image: Image,
  clusters: ClustersBlock,
  superblock: Superblock,
  parentPageOffset: number,
  requiredEndOffset: number,
): Superblock {
  let sb = superblock;
  const reader = imageReader(image);
  while (childrenPhysicalEnd(image, clusters, parentPageOffset) < requiredEndOffset) {
    let cursor = parentPageOffset;
    let lastOffset = parentPageOffset;
    while (true) {
      const page = readPageView(reader, cursor, clusters);
      lastOffset = cursor;
      if (page.nextOffset === 0) break;
      cursor = page.nextOffset;
    }
    const lastPage = readPageView(reader, lastOffset, clusters);
    let newPageOffset = lastOffset + lastPage.pageSizeBytes;
    if (newPageOffset + lastPage.pageSizeBytes > sb.size) {
      sb = FreeListAllocator.growImage(image, clusters, sb, 'dir', lastPage.pageSizeBytes);
    }
    const nextFieldOffset = lastPage.isContinuation
      ? lastOffset + 9
      : lastOffset + 1 + clusters.dirTypeBytes();
    image.write(nextFieldOffset, packU64le(newPageOffset).toString('binary'));
    const continuation = encodeContinuationPage(
      parentPageOffset,
      clusters,
      PageType.Dir,
      lastPage.clusterType,
      0,
      Buffer.alloc(0),
    );
    writePage(image, newPageOffset, continuation);
  }
  return sb;
}

export function childrenPhysicalEnd(image: Image, clusters: ClustersBlock, parentPageOffset: number): number {
  const reader = imageReader(image);
  let cursor = parentPageOffset;
  let end = 0;
  let first = true;
  while (true) {
    const page = readPageView(reader, cursor, clusters);
    if (first) {
      const header = readDirectoryHeader(reader, cursor, clusters);
      end = Math.max(end, header.childrenStart);
      first = false;
    }
    end = Math.max(end, page.contentOffset + page.contentSize);
    if (page.nextOffset === 0) break;
    cursor = page.nextOffset;
  }
  return end;
}

export function writeDirectoryBytes(
  image: Image,
  clusters: ClustersBlock,
  superblock: Superblock,
  parentPageOffset: number,
  absoluteOffset: number,
  data: Buffer,
): Superblock {
  let sb = ensureChildrenCapacity(image, clusters, superblock, parentPageOffset, absoluteOffset + data.length);
  const reader = imageReader(image);
  let cursor = parentPageOffset;
  let first = true;
  let remaining = data;
  let writeAt = absoluteOffset;
  while (remaining.length > 0) {
    const page = readPageView(reader, cursor, clusters);
    const regionStart = first
      ? readDirectoryHeader(reader, cursor, clusters).childrenStart
      : page.contentOffset;
    const regionEnd = page.contentOffset + page.contentSize;
    first = false;
    if (writeAt >= regionEnd) {
      cursor = page.nextOffset;
      continue;
    }
    if (writeAt < regionStart) writeAt = regionStart;
    const take = Math.min(remaining.length, regionEnd - writeAt);
    image.write(writeAt, remaining.subarray(0, take).toString('binary'));
    remaining = remaining.subarray(take);
    writeAt += take;
    if (remaining.length === 0) break;
    cursor = page.nextOffset;
  }
  return sb;
}

export function listActiveChildNames(
  image: Image,
  clusters: ClustersBlock,
  dirPageOffset: number,
): string[] {
  return listChildren(imageReader(image), dirPageOffset, clusters).map((c) => c.name);
}

export function parentPageForInternal(
  image: Image,
  superblock: Superblock,
  clusters: ClustersBlock,
  internalPath: string,
): number {
  const parent = dirname(internalPath);
  if (parent === '') return superblock.rootPageOffset;
  const entry = resolvePath(image, superblock, clusters, parent, true, false);
  if (entry === null || !isDirEntry(entry)) throw new Error('parent directory missing');
  return entry.contentOffset;
}
