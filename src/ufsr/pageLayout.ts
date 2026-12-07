import type { ClustersBlock } from './clusters.js';
import { PageType } from './binary.js';
import { concatBuffers, packU, packU64le, packU8 } from './wire.js';
import type { Image } from './image.js';
import { readPageView, type ImageReader } from './pages.js';

export function pageHeaderSize(pageType: PageType, clusters: ClustersBlock, continuation: boolean): number {
  if (continuation) return 17;
  const typeBytes = pageType === PageType.Dir ? clusters.dirTypeBytes() : clusters.fileTypeBytes();
  return 1 + typeBytes + 8;
}

export function encodeFirstPage(
  pageType: PageType,
  clusterType: number,
  clusters: ClustersBlock,
  nextOffset: number,
  content: Buffer,
): Buffer {
  const typeBytes = pageType === PageType.Dir ? clusters.dirTypeBytes() : clusters.fileTypeBytes();
  const bits = pageType === PageType.Dir ? clusters.dunBits : clusters.funBits;
  const pageSize = clusters.pageSizeBytes(pageType, clusterType);
  const header = concatBuffers(packU8(pageType & 3), packU(bits, clusterType), packU64le(nextOffset));
  const padLen = pageSize - header.length - content.length;
  if (padLen < 0) throw new Error('page content exceeds cluster capacity');
  return concatBuffers(header, content, Buffer.alloc(padLen));
}

export function encodeContinuationPage(
  chainStartOffset: number,
  clusters: ClustersBlock,
  pageType: PageType,
  clusterType: number,
  nextOffset: number,
  content: Buffer,
): Buffer {
  const pageSize = clusters.pageSizeBytes(pageType, clusterType);
  const header = concatBuffers(packU8(4), packU64le(chainStartOffset), packU64le(nextOffset));
  const padLen = pageSize - header.length - content.length;
  if (padLen < 0) throw new Error('page content exceeds cluster capacity');
  return concatBuffers(header, content, Buffer.alloc(padLen));
}

export function writePage(image: Image, offset: number, page: Buffer): void {
  image.write(offset, page.toString('binary'));
}

export function readPage(image: ImageReader, clusters: ClustersBlock, pageOffset: number) {
  return readPageView(image, pageOffset, clusters);
}
