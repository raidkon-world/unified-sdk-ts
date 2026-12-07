import { readClusterType, type ClustersBlock } from './clusters.js';
import {
  PageType,
  readBytes,
  readString,
  readU64,
  readU8,
} from './binary.js';

export interface PageView {
  pageOffset: number;
  pageType: number;
  clusterType: number;
  pageSizeBytes: number;
  contentOffset: number;
  contentSize: number;
  nextOffset: number;
  isContinuation: boolean;
  chainStartOffset: number;
}

export interface ImageReader {
  read(offset: number, length: number): Buffer;
  size(): number;
}

function readPageHeader(
  image: ImageReader,
  pageOffset: number,
  clusters: ClustersBlock,
  chainStartOffset = pageOffset,
): PageView {
  const flags = readU8(image.read(pageOffset, 1), 0);
  const pageContinue = (flags >> 2) & 1;
  if (pageContinue) {
    const header = image.read(pageOffset, 17);
    const startOffset = Number(readU64(header, 1));
    const nextOffset = Number(readU64(header, 9));
    const start = readPageHeader(image, startOffset, clusters, startOffset);
    const pageSizeBytes = clusters.pageSizeBytes(start.pageType as PageType, start.clusterType);
    return {
      pageOffset,
      pageType: start.pageType,
      clusterType: start.clusterType,
      pageSizeBytes,
      contentOffset: pageOffset + 17,
      contentSize: pageSizeBytes - 17,
      nextOffset,
      isContinuation: true,
      chainStartOffset: startOffset,
    };
  }

  const pageType = flags & 3;
  const typeBytes = pageType === PageType.Dir ? clusters.dirTypeBytes() : clusters.fileTypeBytes();
  const headerSize = 1 + typeBytes + 8;
  const header = image.read(pageOffset, headerSize);
  const clusterType = readClusterType(header, 1, typeBytes);
  const nextOffset = Number(readU64(header, 1 + typeBytes));
  const pageSizeBytes = clusters.pageSizeBytes(pageType as PageType, clusterType);
  return {
    pageOffset,
    pageType,
    clusterType,
    pageSizeBytes,
    contentOffset: pageOffset + headerSize,
    contentSize: pageSizeBytes - headerSize,
    nextOffset,
    isContinuation: false,
    chainStartOffset,
  };
}

export function readPageView(image: ImageReader, pageOffset: number, clusters: ClustersBlock): PageView {
  return readPageHeader(image, pageOffset, clusters);
}

export function readPayloadRange(
  image: ImageReader,
  clusters: ClustersBlock,
  contentOffset: number,
  logicalSize: number,
  offset = 0,
  length?: number,
): Buffer {
  if (logicalSize <= 0 || offset >= logicalSize) return Buffer.alloc(0);
  const maxLength = length ?? logicalSize - offset;
  const wanted = Math.min(maxLength, logicalSize - offset);
  const chunks: Buffer[] = [];
  let pageOffset = contentOffset;
  let skipped = 0;
  let collected = 0;

  while (pageOffset !== 0 && collected < wanted) {
    const page = readPageView(image, pageOffset, clusters);
    const pageData = image.read(page.contentOffset, page.contentSize);
    const pageLogicalEnd = skipped + page.contentSize;
    if (pageLogicalEnd > offset) {
      const startInPage = Math.max(0, offset - skipped);
      const available = Math.min(page.contentSize - startInPage, wanted - collected);
      if (available > 0) {
        chunks.push(pageData.subarray(startInPage, startInPage + available));
        collected += available;
      }
    }
    skipped += page.contentSize;
    pageOffset = page.nextOffset;
  }

  return Buffer.concat(chunks);
}

export function readPayloadString(
  image: ImageReader,
  clusters: ClustersBlock,
  contentOffset: number,
  logicalSize: number,
  offset = 0,
  length?: number,
): string {
  return readPayloadRange(image, clusters, contentOffset, logicalSize, offset, length).toString('utf8');
}

export function readSymlinkTarget(
  image: ImageReader,
  clusters: ClustersBlock,
  contentOffset: number,
  logicalSize: number,
): string {
  return readPayloadString(image, clusters, contentOffset, logicalSize);
}

export { readBytes, readString };
