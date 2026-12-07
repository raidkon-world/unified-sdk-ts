import xxhash from 'xxhash-wasm';
import {
  BUCKET_SIZE,
  INDEX_HEADER_SIZE,
  PageType,
  readString,
  readU32,
  readU64,
  readU8,
} from './binary.js';
import type { ClustersBlock } from './clusters.js';
import { parseChildRecord, type ChildRecord } from './directory.js';
import { normInternal } from './paths.js';
import type { ImageReader } from './pages.js';
import { readPageView } from './pages.js';

let hashApi: Awaited<ReturnType<typeof xxhash>> | null = null;

export async function initPathHash(): Promise<void> {
  if (!hashApi) hashApi = await xxhash();
}

export function pathHashSync(internalPath: string, seed: bigint): bigint {
  if (!hashApi) throw new Error('path hash not initialized; call initPathHash() first');
  const norm = normInternal(internalPath);
  const full = hashApi.h64(norm, seed);
  const hex = full.toString(16).padStart(16, '0');
  return BigInt(`0x${hex.slice(0, 15)}`);
}

export interface IndexHeader {
  typeIndex: number;
  pathHashSeed: bigint;
  bucketCount: number;
  minHash: bigint;
  maxHash: bigint;
  bucketTableOffset: number;
}

export interface IndexRecord {
  offset: number;
  hash: bigint;
  path: string;
  parentOffset: number;
  innerParentOffset: number;
  contentOffset: number;
}

export function readIndexHeader(image: ImageReader, indexPageOffset: number, clusters: ClustersBlock): IndexHeader {
  const page = readPageView(image, indexPageOffset, clusters);
  if (page.pageType !== PageType.File) throw new Error('index page must be file type');
  const content = image.read(page.contentOffset, page.contentSize);
  return {
    typeIndex: readU8(content, 0) & 0x0f,
    pathHashSeed: readU64(content, 4),
    bucketCount: Number(readU64(content, 12)),
    minHash: readU64(content, 20),
    maxHash: readU64(content, 28),
    bucketTableOffset: page.contentOffset,
  };
}

export function readIndexRecord(image: ImageReader, recordOffset: number): IndexRecord {
  const header = image.read(recordOffset, 16);
  const hash = readU64(header, 0);
  const pathSize = Number(readU64(header, 8));
  const path = readString(image.read(recordOffset + 16, pathSize), 0, pathSize);
  const tail = image.read(recordOffset + 16 + pathSize, 24);
  return {
    offset: recordOffset,
    hash,
    path,
    parentOffset: Number(readU64(tail, 0)),
    innerParentOffset: Number(readU64(tail, 8)),
    contentOffset: Number(readU64(tail, 16)),
  };
}

function findBucketOffset(image: ImageReader, header: IndexHeader, hash: bigint): number | null {
  const imageStart = header.bucketTableOffset + INDEX_HEADER_SIZE;
  let lo = 0;
  let hi = header.bucketCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const bucketOffset = imageStart + mid * BUCKET_SIZE;
    const bucketHash = readU64(image.read(bucketOffset, 8), 0);
    if (bucketHash === hash) return bucketOffset;
    if (bucketHash < hash) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

export function resolveViaIndex(
  image: ImageReader,
  indexPageOffset: number,
  clusters: ClustersBlock,
  internalPath: string,
): IndexRecord | null {
  const norm = normInternal(internalPath);
  const header = readIndexHeader(image, indexPageOffset, clusters);
  const hash = pathHashSync(norm, header.pathHashSeed);
  if (hash < header.minHash || hash > header.maxHash) return null;
  const bucketOffset = findBucketOffset(image, header, hash);
  if (bucketOffset === null) return null;
  const bucketHash = readU64(image.read(bucketOffset, 8), 0);
  if (bucketHash !== hash) return null;
  const recordOffset = Number(readU64(image.read(bucketOffset + 8, 8), 0));
  const record = readIndexRecord(image, recordOffset);
  if (record.path !== norm) return null;
  return record;
}

export function hydrateChildFromIndex(
  image: ImageReader,
  record: IndexRecord,
  clusters: ClustersBlock,
): ChildRecord | null {
  const childOffset = record.parentOffset + record.innerParentOffset;
  const flags = readU8(image.read(childOffset, 1), 0);
  const type = flags & 3;
  const nameSize = readU32(image.read(childOffset + 25, 4), 0);
  const n = type === 0 ? clusters.dirTypeBytes() : clusters.fileTypeBytes();
  const size = 47 + n + nameSize;
  return parseChildRecord(image.read(childOffset, size), childOffset, clusters);
}
