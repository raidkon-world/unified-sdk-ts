import {
  BUCKET_SIZE,
  INDEX_HEADER_SIZE,
  PageType,
  readU64,
} from './binary.js';
import type { ClustersBlock } from './clusters.js';
import type { Superblock } from './format.js';
import type { Image } from './image.js';
import { readPageView } from './pages.js';
import { pageHeaderSize } from './pageLayout.js';
import { FreeListAllocator, FreeRangeList } from './freelist.js';
import { packU64le } from './wire.js';
import { splitBlob, writeChainSequential, sequentialPageCount, encodePageChain } from './chainWriter.js';

export { sequentialPageCount, writeChainSequential };

function imageReader(image: Image) {
  return {
    read: (offset: number, length: number) => Buffer.from(image.read(offset, length), 'binary'),
    size: () => image.size(),
  };
}

export function planRecordChunks(
  clusters: ClustersBlock,
  pageType: PageType,
  clusterType: number,
  firstPagePrefix: Buffer,
  records: Buffer[],
): Buffer[] {
  const pageSize = clusters.pageSizeBytes(pageType, clusterType);
  const headerSize = pageHeaderSize(pageType, clusters, false);
  const contHeader = pageHeaderSize(pageType, clusters, true);
  const firstCap = pageSize - headerSize - firstPagePrefix.length;
  const contCap = pageSize - contHeader;
  const maxRecord = records.reduce((max, r) => Math.max(max, r.length), 0);
  if (maxRecord > contCap) throw new Error('directory child record exceeds page capacity');
  const blobChunks: Buffer[] = [];
  let current = Buffer.alloc(0);
  let capacity = firstCap;
  for (const record of records) {
    if (record.length === 0) continue;
    if (current.length + record.length > capacity) {
      if (current.length > 0) blobChunks.push(current);
      current = Buffer.from(record);
      capacity = contCap;
      continue;
    }
    current = Buffer.concat([current, record]);
  }
  if (current.length > 0) blobChunks.push(current);
  return blobChunks.length > 0 ? blobChunks : [Buffer.alloc(0)];
}

export function packedChainChildrenEndOffset(
  clusters: ClustersBlock,
  pageType: PageType,
  clusterType: number,
  pageOffset: number,
  firstPagePrefixLen: number,
  recordChunks: Buffer[],
): number {
  const headerSize = pageHeaderSize(pageType, clusters, false);
  if (recordChunks.length === 0 || (recordChunks.length === 1 && recordChunks[0].length === 0)) {
    return pageOffset + headerSize + firstPagePrefixLen;
  }
  const pageSize = clusters.pageSizeBytes(pageType, clusterType);
  const lastIdx = recordChunks.length - 1;
  const lastChunk = recordChunks[lastIdx];
  if (lastIdx === 0) return pageOffset + headerSize + firstPagePrefixLen + lastChunk.length;
  const lastPageOffset = pageOffset + lastIdx * pageSize;
  const contHeader = pageHeaderSize(pageType, clusters, true);
  return lastPageOffset + contHeader + lastChunk.length;
}

export function writeRecordChainSequential(
  image: Image,
  clusters: ClustersBlock,
  pageType: PageType,
  clusterType: number,
  cursor: number,
  firstPagePrefix: Buffer,
  records: Buffer[],
): [number, number] {
  const pageSize = clusters.pageSizeBytes(pageType, clusterType);
  const blobChunks = planRecordChunks(clusters, pageType, clusterType, firstPagePrefix, records);
  const offsets = [cursor];
  for (let i = 1; i < blobChunks.length; i++) offsets.push(offsets[i - 1] + pageSize);
  encodePageChain(image, clusters, pageType, clusterType, offsets, blobChunks, firstPagePrefix);
  return [cursor, offsets[offsets.length - 1] + pageSize];
}

function collectContinuationOffsets(image: Image, clusters: ClustersBlock, indexPageOffset: number): number[] {
  const out: number[] = [];
  const reader = imageReader(image);
  let page = readPageView(reader, indexPageOffset, clusters);
  let cursor = page.nextOffset;
  while (cursor !== 0) {
    out.push(cursor);
    page = readPageView(reader, cursor, clusters);
    cursor = page.nextOffset;
  }
  return out;
}

export function writeAllBuckets(
  image: Image,
  clusters: ClustersBlock,
  superblock: Superblock,
  indexPageOffset: number,
  buckets: Array<{ hash: bigint; recordOffset: number }>,
): Superblock {
  const blob = Buffer.concat(buckets.flatMap((b) => [packU64le(b.hash), packU64le(b.recordOffset)]));
  return writeBucketBlob(image, clusters, superblock, indexPageOffset, blob);
}

function writeBucketBlob(
  image: Image,
  clusters: ClustersBlock,
  superblock: Superblock,
  indexPageOffset: number,
  bucketBlob: Buffer,
): Superblock {
  const reader = imageReader(image);
  const firstPage = readPageView(reader, indexPageOffset, clusters);
  const headerPrefix = Buffer.from(image.read(firstPage.contentOffset, INDEX_HEADER_SIZE), 'binary');
  const oldContinuations = collectContinuationOffsets(image, clusters, indexPageOffset);
  const pageType = PageType.File;
  const clusterType = firstPage.clusterType;
  const pageSize = firstPage.pageSizeBytes;
  const headerSize = pageHeaderSize(pageType, clusters, false);
  const contHeader = pageHeaderSize(pageType, clusters, true);
  const firstCap = pageSize - headerSize - INDEX_HEADER_SIZE;
  const contCap = pageSize - contHeader;
  const chunks = splitBlob(bucketBlob, firstCap, contCap);
  const needPages = chunks.length;
  const havePages = 1 + oldContinuations.length;
  const offsets = [indexPageOffset];
  let sb = superblock;

  if (needPages > havePages) {
    for (let i = 1; i < havePages; i++) offsets.push(oldContinuations[i - 1]);
    let lastOffset = offsets[offsets.length - 1];
    let lastPage = readPageView(reader, lastOffset, clusters);
    for (let i = 0; i < needPages - havePages; i++) {
      const newPageOffset = lastOffset + lastPage.pageSizeBytes;
      if (newPageOffset + lastPage.pageSizeBytes > sb.size) {
        sb = FreeListAllocator.growImage(image, clusters, sb, 'file', lastPage.pageSizeBytes);
      }
      offsets.push(newPageOffset);
      lastOffset = newPageOffset;
      lastPage = readPageView(reader, lastOffset, clusters);
    }
  } else if (needPages <= oldContinuations.length) {
    for (let i = 1; i < needPages; i++) offsets.push(oldContinuations[i - 1]);
    for (let i = needPages - 1; i < oldContinuations.length; i++) {
      const off = oldContinuations[i];
      const page = readPageView(reader, off, clusters);
      FreeRangeList.append(image, clusters, sb, 'file', { start: off, end: off + page.pageSizeBytes });
    }
  } else {
    for (let i = 1; i < needPages; i++) offsets.push(oldContinuations[i - 1]);
  }

  encodePageChain(image, clusters, pageType, clusterType, offsets, chunks, headerPrefix);
  return sb;
}

export function readAllBuckets(
  image: Image,
  clusters: ClustersBlock,
  indexPageOffset: number,
  count: number,
): Array<{ hash: bigint; recordOffset: number }> {
  const buckets: Array<{ hash: bigint; recordOffset: number }> = [];
  const reader = imageReader(image);
  const firstPage = readPageView(reader, indexPageOffset, clusters);
  let cursor = indexPageOffset;
  let first = true;
  let bucketIndex = 0;
  while (cursor !== 0 && bucketIndex < count) {
    const page = readPageView(reader, cursor, clusters);
    const regionStart = first ? page.contentOffset + INDEX_HEADER_SIZE : page.contentOffset;
    const regionBytes = first ? page.contentSize - INDEX_HEADER_SIZE : page.contentSize;
    first = false;
    let offset = regionStart;
    const regionEnd = regionStart + regionBytes;
    while (offset + BUCKET_SIZE <= regionEnd && bucketIndex < count) {
      const raw = Buffer.from(image.read(offset, BUCKET_SIZE), 'binary');
      buckets.push({ hash: readU64(raw, 0), recordOffset: Number(readU64(raw, 8)) });
      offset += BUCKET_SIZE;
      bucketIndex++;
    }
    cursor = page.nextOffset;
  }
  return buckets;
}
