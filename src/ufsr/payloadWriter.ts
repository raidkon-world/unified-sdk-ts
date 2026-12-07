import { ChildType, PageType } from './binary.js';
import type { ClustersBlock } from './clusters.js';
import type { Superblock } from './format.js';
import type { Image } from './image.js';
import { readPageView } from './pages.js';
import { encodeFirstPage, encodeContinuationPage, pageHeaderSize, writePage } from './pageLayout.js';
import { patchChildPayloadMeta } from './childRecord.js';
import { FreeListAllocator } from './freelist.js';
import type { ResolvedEntry } from './resolver.js';
import { isDirEntry, isSymlinkEntry } from './resolver.js';
import { readChildRecord } from './childRecord.js';

export interface PayloadPlan {
  clusterType: number;
  pageType: PageType;
  pages: number;
  totalBytes: number;
  pageOffsets: number[];
}

export function planPayloadChain(clusters: ClustersBlock, pageType: PageType, dataLength: number): {
  clusterType: number;
  pages: number;
  needBytes: number;
} {
  const headerSize = pageHeaderSize(pageType, clusters, false);
  const contHeader = pageHeaderSize(pageType, clusters, true);
  const listType = pageType === PageType.Dir ? clusters.dirSizesKib : clusters.fileSizesKib;
  let clusterType = 0;
  for (let index = 0; index < listType.length; index++) {
    const pageSize = listType[index] * 1024;
    if (pageSize - headerSize >= dataLength) {
      clusterType = index;
      break;
    }
    clusterType = index;
  }
  const pageSize = clusters.pageSizeBytes(pageType, clusterType);
  const firstCap = pageSize - headerSize;
  const contCap = pageSize - contHeader;
  if (dataLength <= firstCap) {
    return { clusterType, pages: 1, needBytes: pageSize };
  }
  const remaining = dataLength - firstCap;
  const extra = Math.ceil(remaining / contCap);
  return { clusterType, pages: 1 + extra, needBytes: pageSize * (1 + extra) };
}

function allocatePage(
  image: Image,
  clusters: ClustersBlock,
  superblock: Superblock,
  listType: 'dir' | 'file',
  pageSize: number,
  excludeStart: number | null,
  excludeEnd: number | null,
): number {
  for (let i = 0; i < 8; i++) {
    const offset = FreeListAllocator.allocate(image, clusters, superblock, listType, pageSize);
    if (
      excludeStart === null
      || excludeEnd === null
      || offset + pageSize <= excludeStart
      || offset >= excludeEnd
    ) {
      return offset;
    }
    const tail = superblock.size;
    FreeListAllocator.growImage(image, clusters, superblock, listType, pageSize);
    return tail;
  }
  throw new Error('cannot allocate payload outside directory children');
}

export function allocateAndWritePayload(
  image: Image,
  clusters: ClustersBlock,
  superblock: Superblock,
  pageType: PageType,
  data: Buffer,
  excludeStart: number | null = null,
  excludeEnd: number | null = null,
): PayloadPlan {
  const plan = planPayloadChain(clusters, pageType, data.length);
  const clusterType = plan.clusterType;
  const pageSize = clusters.pageSizeBytes(pageType, clusterType);
  const offsets: number[] = [];
  const listType = pageType === PageType.Dir ? 'dir' : 'file';
  for (let i = 0; i < plan.pages; i++) {
    offsets.push(allocatePage(image, clusters, superblock, listType, pageSize, excludeStart, excludeEnd));
  }
  const headerSize = pageHeaderSize(pageType, clusters, false);
  const contHeader = pageHeaderSize(pageType, clusters, true);
  const chainStart = offsets[0];
  let cursor = 0;
  for (let i = 0; i < plan.pages; i++) {
    const offset = offsets[i];
    const nextOff = i + 1 < plan.pages ? offsets[i + 1] : 0;
    if (i === 0) {
      const chunk = data.subarray(0, pageSize - headerSize);
      writePage(image, offset, encodeFirstPage(pageType, clusterType, clusters, nextOff, chunk));
      cursor += chunk.length;
    } else {
      const chunk = data.subarray(cursor, cursor + pageSize - contHeader);
      writePage(image, offset, encodeContinuationPage(chainStart, clusters, pageType, clusterType, nextOff, chunk));
      cursor += chunk.length;
    }
  }
  return { clusterType, pageType, pages: plan.pages, totalBytes: data.length, pageOffsets: offsets };
}

function imageReader(image: Image) {
  return {
    read: (offset: number, length: number) => Buffer.from(image.read(offset, length), 'binary'),
    size: () => image.size(),
  };
}

export function writePayloadInPlace(
  image: Image,
  clusters: ClustersBlock,
  entry: ResolvedEntry,
  data: Buffer,
): void {
  const reader = imageReader(image);
  let cursor = entry.contentOffset;
  let remaining = data;
  while (remaining.length > 0 && cursor !== 0) {
    const page = readPageView(reader, cursor, clusters);
    const take = Math.min(remaining.length, page.contentSize);
    const chunk = remaining.subarray(0, take);
    const padded = Buffer.concat([chunk, Buffer.alloc(page.contentSize - chunk.length)]);
    image.write(page.contentOffset, padded.toString('binary'));
    remaining = remaining.subarray(take);
    cursor = page.nextOffset;
  }
  const child = readChildRecord(image, clusters, entry.childOffset);
  patchChildPayloadMeta(image, clusters, entry.childOffset, data.length, child.clusterType, child.pages, entry.contentOffset);
}

export function rewriteExistingPayload(
  image: Image,
  clusters: ClustersBlock,
  superblock: Superblock,
  entry: ResolvedEntry,
  data: Buffer,
): PayloadPlan {
  const pageType = isDirEntry(entry) ? PageType.Dir : isSymlinkEntry(entry) ? PageType.Symlink : PageType.File;
  const child = readChildRecord(image, clusters, entry.childOffset);
  const plan = planPayloadChain(clusters, pageType, data.length);
  if (plan.pages === child.pages && plan.clusterType === child.clusterType) {
    writePayloadInPlace(image, clusters, entry, data);
    return { clusterType: child.clusterType, pageType, pages: child.pages, totalBytes: data.length, pageOffsets: [entry.contentOffset] };
  }
  const pageSize = clusters.pageSizeBytes(pageType, child.clusterType);
  const headerSize = pageHeaderSize(pageType, clusters, false);
  if (data.length <= pageSize - headerSize && plan.pages === 1 && child.pages === 1) {
    writePayloadInPlace(image, clusters, entry, data);
    return { clusterType: child.clusterType, pageType, pages: 1, totalBytes: data.length, pageOffsets: [entry.contentOffset] };
  }
  FreeListAllocator.releaseChain(image, clusters, superblock, entry.contentOffset, child.pages, pageType, child.clusterType);
  const newPlan = allocateAndWritePayload(image, clusters, superblock, pageType, data);
  patchChildPayloadMeta(image, clusters, entry.childOffset, data.length, newPlan.clusterType, newPlan.pages, newPlan.pageOffsets[0]);
  return newPlan;
}
