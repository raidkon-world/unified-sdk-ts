import { PageType } from './binary.js';
import type { ClustersBlock } from './clusters.js';
import type { Image } from './image.js';
import {
  encodeContinuationPage,
  encodeFirstPage,
  pageHeaderSize,
  writePage,
} from './pageLayout.js';

export function splitBlob(blob: Buffer, firstCap: number, contCap: number): Buffer[] {
  if (blob.length === 0) return [Buffer.alloc(0)];
  const chunks = [blob.subarray(0, firstCap)];
  let rest = blob.subarray(chunks[0].length);
  while (rest.length > 0) {
    const chunk = rest.subarray(0, contCap);
    chunks.push(chunk);
    rest = rest.subarray(chunk.length);
  }
  return chunks;
}

function encodeChain(
  image: Image,
  clusters: ClustersBlock,
  pageType: PageType,
  clusterType: number,
  offsets: number[],
  chunks: Buffer[],
  headerPrefix: Buffer,
): void {
  for (let i = 0; i < chunks.length; i++) {
    const nextOff = i + 1 < chunks.length ? offsets[i + 1] : 0;
    const page = i === 0
      ? encodeFirstPage(pageType, clusterType, clusters, nextOff, Buffer.concat([headerPrefix, chunks[i]]))
      : encodeContinuationPage(offsets[0], clusters, pageType, clusterType, nextOff, chunks[i]);
    writePage(image, offsets[i], page);
  }
}

export function encodePageChain(
  image: Image,
  clusters: ClustersBlock,
  pageType: PageType,
  clusterType: number,
  offsets: number[],
  chunks: Buffer[],
  headerPrefix: Buffer,
): void {
  encodeChain(image, clusters, pageType, clusterType, offsets, chunks, headerPrefix);
}

export function writeChainSequential(
  image: Image,
  clusters: ClustersBlock,
  pageType: PageType,
  clusterType: number,
  cursor: number,
  firstPagePrefix: Buffer,
  blob: Buffer,
): [number, number] {
  const pageSize = clusters.pageSizeBytes(pageType, clusterType);
  const headerSize = pageHeaderSize(pageType, clusters, false);
  const contHeader = pageHeaderSize(pageType, clusters, true);
  const firstCap = pageSize - headerSize - firstPagePrefix.length;
  const contCap = pageSize - contHeader;
  const chunks = splitBlob(blob, firstCap, contCap);
  const offsets = [cursor];
  for (let i = 1; i < chunks.length; i++) offsets.push(offsets[i - 1] + pageSize);
  encodeChain(image, clusters, pageType, clusterType, offsets, chunks, firstPagePrefix);
  return [cursor, offsets[offsets.length - 1] + pageSize];
}

export function sequentialPageCount(
  clusters: ClustersBlock,
  pageType: PageType,
  clusterType: number,
  firstPagePrefixLen: number,
  blobLen: number,
): number {
  const pageSize = clusters.pageSizeBytes(pageType, clusterType);
  const headerSize = pageHeaderSize(pageType, clusters, false);
  const contHeader = pageHeaderSize(pageType, clusters, true);
  const firstCap = pageSize - headerSize - firstPagePrefixLen;
  const contCap = pageSize - contHeader;
  return splitBlob(Buffer.alloc(blobLen), firstCap, contCap).length;
}
