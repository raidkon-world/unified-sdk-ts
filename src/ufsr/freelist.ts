import fs from 'node:fs';
import {
  FREE_LIST_REGION_SIZE,
  FREE_RANGE_SIZE,
  PageType,
  readU64,
} from './binary.js';
import type { ClustersBlock } from './clusters.js';
import type { Superblock } from './format.js';
import { parseSuperblock, withSuperblockSize, writeSuperblock } from './format.js';
import {
  globLockFiles,
  type Image,
  LOCK_EX,
  LOCK_NB,
  LOCK_UN,
  releaseLockFile,
  sidecarLockPath,
  sleepMs,
  tryExclusiveLock,
} from './image.js';
import { readPageView } from './pages.js';
import { encodeFirstPage, writePage } from './pageLayout.js';
import { packU64le } from './wire.js';
import { writeChainSequential, sequentialPageCount } from './chainWriter.js';

export interface FreeRange {
  start: number;
  end: number;
}

export function freeRangeLength(fr: FreeRange): number {
  return fr.end - fr.start;
}

export class FreeRangeList {
  static read(image: Image, clusters: ClustersBlock, freeClusterOffset: number): FreeRange[] {
    const ranges: FreeRange[] = [];
    let cursor = freeClusterOffset;
    while (cursor !== 0) {
      const page = readPageView({ read: (o, l) => Buffer.from(image.read(o, l), 'binary'), size: () => image.size() }, cursor, clusters);
      const content = Buffer.from(image.read(page.contentOffset, page.contentSize), 'binary');
      let pos = 0;
      while (pos + FREE_RANGE_SIZE <= content.length) {
        const start = Number(readU64(content, pos));
        const end = Number(readU64(content, pos + 8));
        if (start === 0 && end === 0) {
          pos += FREE_RANGE_SIZE;
          continue;
        }
        if (start < end) ranges.push({ start, end });
        pos += FREE_RANGE_SIZE;
      }
      cursor = page.nextOffset;
    }
    return ranges;
  }

  static write(image: Image, clusters: ClustersBlock, freeClusterOffset: number, ranges: FreeRange[]): void {
    const blob = Buffer.concat(ranges.flatMap((r) => [packU64le(r.start), packU64le(r.end)]));
    const pageType = PageType.File;
    const clusterType = 0;
    const pageSize = clusters.pageSizeBytes(pageType, clusterType);
    const maxPages = Math.max(1, FREE_LIST_REGION_SIZE) / Math.max(1, pageSize);
    const needPages = sequentialPageCount(clusters, pageType, clusterType, 0, blob.length);
    if (needPages > maxPages) throw new Error('free list exceeds slot capacity');
    writeChainSequential(image, clusters, pageType, clusterType, freeClusterOffset, Buffer.alloc(0), blob);
  }

  static append(
    image: Image,
    clusters: ClustersBlock,
    superblock: Superblock,
    listType: 'dir' | 'file',
    freeRange: FreeRange,
  ): void {
    const offset = listType === 'dir'
      ? superblock.freeDirsClusterOffset
      : superblock.freeFilesClusterOffset;
    const ranges = FreeRangeList.read(image, clusters, offset);
    ranges.push(freeRange);
    FreeRangeList.write(image, clusters, offset, ranges);
  }

  static readRanges(
    image: Image,
    clusters: ClustersBlock,
    superblock: Superblock,
    listType: 'dir' | 'file',
  ): FreeRange[] {
    const offset = listType === 'dir'
      ? superblock.freeDirsClusterOffset
      : superblock.freeFilesClusterOffset;
    return FreeRangeList.read(image, clusters, offset);
  }

  static totalFreeBytes(image: Image, clusters: ClustersBlock, superblock: Superblock): number {
    let total = 0;
    for (const listType of ['dir', 'file'] as const) {
      for (const fr of FreeRangeList.readRanges(image, clusters, superblock, listType)) {
        total += freeRangeLength(fr);
      }
    }
    return total;
  }
}

export class SidecarLocks {
  static direntLockPath(image: Image, parentOffset: number): string {
    return sidecarLockPath(image.path(), `.dirent.${parentOffset}.lock`);
  }

  static freelistLockPath(image: Image, lockType: string, rangeStart: number): string {
    return sidecarLockPath(image.path(), `.freelist.${lockType}.${rangeStart}.lock`);
  }

  static reservedPrefixes(image: Image, lockType: string): Array<{ start: number; end: number }> {
    const pattern = `.freelist.${lockType}.`;
    const reserved: Array<{ start: number; end: number }> = [];
    for (const lockPath of globLockFiles(image.path(), pattern)) {
      const m = lockPath.match(new RegExp(`\\.freelist\\.${lockType}\\.(\\d+)\\.lock$`));
      if (!m) continue;
      const start = Number(m[1]);
      let raw = Buffer.alloc(0);
      try {
        raw = fs.readFileSync(lockPath);
      } catch {
        raw = Buffer.alloc(0);
      }
      const length = raw.length >= 8 ? Number(readU64(raw, 0)) : 0;
      if (length > 0) reserved.push({ start, end: start + length });
    }
    return reserved;
  }

  static overlapsReserved(start: number, length: number, reserved: Array<{ start: number; end: number }>): boolean {
    const end = start + length;
    for (const item of reserved) {
      if (start < item.end && end > item.start) return true;
    }
    return false;
  }

  static acquireDirentLock(image: Image, parentOffset: number, attempts = 40): boolean {
    const lockPath = SidecarLocks.direntLockPath(image, parentOffset);
    for (let i = 0; i < attempts; i++) {
      if (tryExclusiveLock(lockPath)) return true;
      sleepMs(Math.min(50 * 2 ** i, 2000));
    }
    return false;
  }

  static releaseDirentLock(image: Image, parentOffset: number): void {
    releaseLockFile(SidecarLocks.direntLockPath(image, parentOffset));
  }

  static acquireFreelistLock(
    image: Image,
    lockType: string,
    rangeStart: number,
    reservedBytes: number,
    attempts = 40,
  ): boolean {
    const lockPath = SidecarLocks.freelistLockPath(image, lockType, rangeStart);
    for (let i = 0; i < attempts; i++) {
      if (!tryExclusiveLock(lockPath)) {
        sleepMs(Math.min(50 * 2 ** i, 2000));
        continue;
      }
      try {
        const existing = fs.existsSync(lockPath) ? fs.readFileSync(lockPath) : Buffer.alloc(0);
        if (existing.length > 0) {
          releaseLockFile(lockPath);
          sleepMs(50);
          continue;
        }
        fs.writeFileSync(lockPath, packU64le(reservedBytes));
        return true;
      } catch {
        releaseLockFile(lockPath);
      }
      sleepMs(Math.min(50 * 2 ** i, 2000));
    }
    return false;
  }

  static releaseFreelistLock(image: Image, lockType: string, rangeStart: number): void {
    releaseLockFile(SidecarLocks.freelistLockPath(image, lockType, rangeStart));
  }

  static cleanupLocks(image: Image, clusters: ClustersBlock, superblock: Superblock): void {
    if (!image.flock(LOCK_EX | LOCK_NB)) return;
    try {
      for (const lockPath of globLockFiles(image.path(), '.freelist.')) {
        SidecarLocks.consumeFreelistLock(image, clusters, superblock, lockPath);
      }
      for (const lockPath of globLockFiles(image.path(), '.dirent.')) {
        releaseLockFile(lockPath);
      }
    } finally {
      image.flock(LOCK_UN);
    }
  }

  private static consumeFreelistLock(
    image: Image,
    clusters: ClustersBlock,
    superblock: Superblock,
    lockPath: string,
  ): void {
    const m = lockPath.match(/\.freelist\.(dir|files)\.(\d+)\.lock$/);
    if (!m) return;
    let raw = Buffer.alloc(0);
    try {
      raw = fs.readFileSync(lockPath);
    } catch {
      return;
    }
    const listType = m[1] === 'dir' ? 'dir' : 'file';
    const start = Number(m[2]);
    const reserved = raw.length >= 8 ? Number(readU64(raw, 0)) : 0;
    if (reserved <= 0) {
      releaseLockFile(lockPath);
      return;
    }
    const listOffset = listType === 'dir'
      ? superblock.freeDirsClusterOffset
      : superblock.freeFilesClusterOffset;
    const ranges = FreeRangeList.read(image, clusters, listOffset);
    const newRanges: FreeRange[] = [];
    for (const fr of ranges) {
      if (fr.start === start && freeRangeLength(fr) >= reserved) {
        const newStart = fr.start + reserved;
        if (newStart < fr.end) newRanges.push({ start: newStart, end: fr.end });
        continue;
      }
      newRanges.push(fr);
    }
    FreeRangeList.write(image, clusters, listOffset, newRanges);
    releaseLockFile(lockPath);
  }
}

export class FreeListAllocator {
  static allocate(
    image: Image,
    clusters: ClustersBlock,
    superblock: Superblock,
    listType: 'dir' | 'file',
    needBytes: number,
  ): number {
    let sb = superblock;
    for (let attempt = 0; attempt < 40; attempt++) {
      sb = parseSuperblock(Buffer.from(image.read(0, 56), 'binary'));
      const offset = FreeListAllocator.tryAllocate(image, clusters, sb, listType, needBytes);
      if (offset !== null) return offset;
      sb = FreeListAllocator.growImage(image, clusters, sb, listType, needBytes);
    }
    throw new Error('cannot allocate UFSR range');
  }

  private static tryAllocate(
    image: Image,
    clusters: ClustersBlock,
    superblock: Superblock,
    listType: 'dir' | 'file',
    needBytes: number,
  ): number | null {
    const lockType = listType === 'dir' ? 'dir' : 'files';
    const listOffset = listType === 'dir'
      ? superblock.freeDirsClusterOffset
      : superblock.freeFilesClusterOffset;
    const reserved = SidecarLocks.reservedPrefixes(image, lockType);
    for (const fr of FreeRangeList.read(image, clusters, listOffset)) {
      if (freeRangeLength(fr) < needBytes) continue;
      if (SidecarLocks.overlapsReserved(fr.start, needBytes, reserved)) continue;
      if (!SidecarLocks.acquireFreelistLock(image, lockType, fr.start, needBytes)) continue;
      return fr.start;
    }
    return null;
  }

  static growImage(
    image: Image,
    clusters: ClustersBlock,
    superblock: Superblock,
    listType: 'dir' | 'file',
    needBytes: number,
  ): Superblock {
    for (let attempt = 0; attempt < 40; attempt++) {
      if (image.flock(LOCK_EX | LOCK_NB)) {
        try {
          const current = parseSuperblock(Buffer.from(image.read(0, 56), 'binary'));
          const oldSize = current.size;
          let newSize = Math.max(Math.floor(oldSize * 1.3), oldSize + needBytes + 4096);
          if (newSize <= oldSize) newSize = oldSize + needBytes + 4096;
          image.truncate(newSize);
          const updated = withSuperblockSize(current, newSize);
          writeSuperblock(image, updated);
          FreeRangeList.append(image, clusters, updated, listType, { start: oldSize, end: newSize });
          SidecarLocks.cleanupLocks(image, clusters, updated);
          image.sync();
          return updated;
        } finally {
          image.flock(LOCK_UN);
        }
      }
      sleepMs(Math.min(50 * 2 ** attempt, 2000));
    }
    throw new Error('cannot grow UFSR image');
  }

  static pageChainRanges(
    image: Image,
    clusters: ClustersBlock,
    contentOffset: number,
    pages: number,
    pageType: PageType,
    clusterType: number,
  ): FreeRange[] {
    const ranges: FreeRange[] = [];
    let cursor = contentOffset;
    const reader = { read: (o: number, l: number) => Buffer.from(image.read(o, l), 'binary'), size: () => image.size() };
    for (let i = 0; i < pages; i++) {
      if (cursor === 0) break;
      const page = readPageView(reader, cursor, clusters);
      ranges.push({ start: cursor, end: cursor + page.pageSizeBytes });
      cursor = page.nextOffset;
    }
    return ranges;
  }

  static releaseChain(
    image: Image,
    clusters: ClustersBlock,
    superblock: Superblock,
    contentOffset: number,
    pages: number,
    pageType: PageType,
    clusterType: number,
  ): void {
    const listType = pageType === PageType.Dir ? 'dir' : 'file';
    for (const fr of FreeListAllocator.pageChainRanges(image, clusters, contentOffset, pages, pageType, clusterType)) {
      FreeRangeList.append(image, clusters, superblock, listType, fr);
    }
  }
}

export { sequentialPageCount } from './chainWriter.js';

export function initFreeListSlots(image: Image, clusters: ClustersBlock, freeDirs: number, freeFiles: number): void {
  const dirPage = encodeFirstPage(PageType.File, 0, clusters, 0, Buffer.alloc(0));
  const filePage = encodeFirstPage(PageType.File, 0, clusters, 0, Buffer.alloc(0));
  const padDirs = Buffer.alloc(FREE_LIST_REGION_SIZE - dirPage.length);
  const padFiles = Buffer.alloc(FREE_LIST_REGION_SIZE - filePage.length);
  writePage(image, freeDirs, Buffer.concat([dirPage, padDirs]));
  writePage(image, freeFiles, Buffer.concat([filePage, padFiles]));
}
