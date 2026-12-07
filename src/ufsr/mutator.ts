import { ChildType, PageType } from './binary.js';
import type { ClustersBlock } from './clusters.js';
import {
  childSizeBytes,
  encodeChildRecord,
  patchChildDeleted,
  patchChildTimes,
  patchChildModeOwner,
  readChildRecord,
} from './childRecord.js';
import { readDirectoryHeader } from './directory.js';
import {
  listActiveChildNames,
  parentPageForInternal,
  reserveChild,
  writeDirectoryBytes,
} from './directoryWriter.js';
import type { Superblock } from './format.js';
import { parseSuperblock } from './format.js';
import { FreeListAllocator, SidecarLocks } from './freelist.js';
import type { Image } from './image.js';
import { LOCK_EX, LOCK_NB, LOCK_UN, sleepMs } from './image.js';
import { pageHeaderSize, encodeFirstPage, writePage } from './pageLayout.js';
import { allocateAndWritePayload, rewriteExistingPayload } from './payloadWriter.js';
import { basename } from './paths.js';
import { insertIndexRecord, removeIndexRecord } from './indexWriter.js';
import {
  isDirEntry,
  resolvePath,
  type ResolvedEntry,
} from './resolver.js';
import { packU64le } from './wire.js';

export class ImageMutator {
  constructor(
    private image: Image,
    private superblock: Superblock,
    private clusters: ClustersBlock,
  ) {}

  superblockState(): Superblock {
    return this.superblock;
  }

  clustersState(): ClustersBlock {
    return this.clusters;
  }

  private refresh(): void {
    this.superblock = parseSuperblock(Buffer.from(this.image.read(0, 56), 'binary'));
  }

  private withImageLock(fn: () => void): void {
    for (let attempt = 0; attempt < 40; attempt++) {
      if (this.image.flock(LOCK_EX | LOCK_NB)) {
        try {
          fn();
          this.image.sync();
          SidecarLocks.cleanupLocks(this.image, this.clusters, this.superblock);
          this.refresh();
          return;
        } finally {
          this.image.flock(LOCK_UN);
        }
      }
      sleepMs(Math.min(50 * 2 ** attempt, 2000));
      this.refresh();
    }
    throw new Error('cannot lock UFSR image');
  }

  private allocatePayloadPage(
    parentPage: number,
    listType: 'dir' | 'file',
    needBytes: number,
    excludeStart: number,
    excludeEnd: number,
  ): number {
    for (let i = 0; i < 8; i++) {
      const offset = FreeListAllocator.allocate(this.image, this.clusters, this.superblock, listType, needBytes);
      if (offset + needBytes <= excludeStart || offset >= excludeEnd) return offset;
      const tail = this.superblock.size;
      this.superblock = FreeListAllocator.growImage(this.image, this.clusters, this.superblock, listType, needBytes);
      return tail;
    }
    throw new Error('cannot allocate payload outside directory children');
  }

  createEntry(
    internalPath: string,
    childType: ChildType,
    mode: number,
    uid: number,
    gid: number,
    payload: Buffer,
  ): void {
    this.withImageLock(() => {
      const name = basename(internalPath);
      const parentPage = parentPageForInternal(this.image, this.superblock, this.clusters, internalPath);
      const childSize = childSizeBytes(this.clusters, childType, name);
      const reader = {
        read: (o: number, l: number) => Buffer.from(this.image.read(o, l), 'binary'),
        size: () => this.image.size(),
      };
      const dirHeader = readDirectoryHeader(reader, parentPage, this.clusters);
      const excludeStart = dirHeader.childrenStart;
      const excludeEnd = dirHeader.endOffset + childSize;

      const pageType = childType === ChildType.Dir
        ? PageType.Dir
        : childType === ChildType.Symlink
          ? PageType.Symlink
          : PageType.File;

      let payloadPlan;
      if (childType === ChildType.Dir) {
        const parentPathB = Buffer.from(internalPath, 'utf8');
        const headerSize = pageHeaderSize(PageType.Dir, this.clusters, false);
        let dirHeaderBytes = Buffer.concat([packU64le(parentPathB.length), parentPathB, packU64le(0)]);
        const clusterType = this.clusters.pickDirCluster(dirHeaderBytes.length, headerSize);
        const pageSize = this.clusters.pageSizeBytes(PageType.Dir, clusterType);
        const contentOffset = this.allocatePayloadPage(parentPage, 'dir', pageSize, excludeStart, excludeEnd);
        const endOffset = contentOffset + headerSize + 16 + parentPathB.length;
        dirHeaderBytes = Buffer.concat([packU64le(parentPathB.length), parentPathB, packU64le(endOffset)]);
        const page = encodeFirstPage(PageType.Dir, clusterType, this.clusters, 0, dirHeaderBytes);
        writePage(this.image, contentOffset, page);
        payloadPlan = { clusterType, pageType: PageType.Dir, pages: 1, pageOffsets: [contentOffset] };
      } else {
        payloadPlan = allocateAndWritePayload(
          this.image,
          this.clusters,
          this.superblock,
          pageType,
          payload,
          excludeStart,
          excludeEnd,
        );
      }

      const childOffset = reserveChild(this.image, this.clusters, this.superblock, parentPage, childSize);
      const encoded = encodeChildRecord(
        this.clusters,
        childType,
        mode,
        uid,
        gid,
        name,
        payload.length,
        payloadPlan.clusterType,
        payloadPlan.pages,
        payloadPlan.pageOffsets[0],
      );
      writeDirectoryBytes(this.image, this.clusters, this.superblock, parentPage, childOffset, encoded);
      this.superblock = insertIndexRecord(
        this.image,
        this.clusters,
        this.superblock,
        internalPath,
        parentPage,
        childOffset,
        payloadPlan.pageOffsets[0],
      );
    });
  }

  rewriteFile(internalPath: string, entry: ResolvedEntry, payload: Buffer): void {
    this.withImageLock(() => {
      rewriteExistingPayload(this.image, this.clusters, this.superblock, entry, payload);
      const now = Math.floor(Date.now() / 1000);
      patchChildTimes(this.image, entry.childOffset, { mtime: now, atime: now, ctime: now });
    });
  }

  deleteEntry(internalPath: string, entry: ResolvedEntry): void {
    this.withImageLock(() => {
      if (isDirEntry(entry)) {
        const children = listActiveChildNames(this.image, this.clusters, entry.contentOffset);
        if (children.length > 0) throw new Error('ENOTEMPTY');
      }
      const child = readChildRecord(this.image, this.clusters, entry.childOffset);
      const pageType = isDirEntry(entry)
        ? PageType.Dir
        : entry.type === ChildType.Symlink
          ? PageType.Symlink
          : PageType.File;
      FreeListAllocator.releaseChain(
        this.image,
        this.clusters,
        this.superblock,
        entry.contentOffset,
        child.pages,
        pageType,
        child.clusterType,
      );
      patchChildDeleted(this.image, entry.childOffset, true);
      this.superblock = removeIndexRecord(this.image, this.clusters, this.superblock, internalPath);
    });
  }

  ensureDirectory(internalPath: string, mode: number, uid = 0, gid = 0, recursive = false): void {
    if (internalPath === '') return;
    const existing = resolvePath(this.image, this.superblock, this.clusters, internalPath, true, true);
    if (existing !== null) {
      if (!isDirEntry(existing)) throw new Error('EEXIST');
      return;
    }
    if (recursive) {
      const parent = internalPath.includes('/') ? internalPath.slice(0, internalPath.lastIndexOf('/')) : '';
      if (parent) this.ensureDirectory(parent, mode, uid, gid, true);
    }
    this.createEntry(internalPath, ChildType.Dir, mode, uid, gid, Buffer.alloc(0));
  }

  mutateMetadata(
    entry: ResolvedEntry,
    opts: { mode?: number; uid?: number; gid?: number; mtime?: number; atime?: number },
  ): void {
    this.withImageLock(() => {
      patchChildModeOwner(this.image, entry.childOffset, opts);
      patchChildTimes(this.image, entry.childOffset, {
        mtime: opts.mtime,
        atime: opts.atime,
        ctime: Math.floor(Date.now() / 1000),
      });
    });
  }
}
