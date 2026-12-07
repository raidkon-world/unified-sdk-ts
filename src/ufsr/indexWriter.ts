import type { ClustersBlock } from './clusters.js';
import type { Superblock } from './format.js';
import type { Image } from './image.js';
import { pathHashSync, readIndexHeader } from './pathIndex.js';
import { FreeListAllocator } from './freelist.js';
import { packU64le } from './wire.js';
import { readAllBuckets, writeAllBuckets } from './indexBuckets.js';
import { readPageView } from './pages.js';

function imageReader(image: Image) {
  return {
    read: (offset: number, length: number) => Buffer.from(image.read(offset, length), 'binary'),
    size: () => image.size(),
  };
}

export function allocateIndexRecord(
  image: Image,
  clusters: ClustersBlock,
  superblock: Superblock,
  path: string,
): number {
  const size = 40 + Buffer.byteLength(path, 'utf8');
  return FreeListAllocator.allocate(image, clusters, superblock, 'file', size);
}

export function writeIndexRecord(
  image: Image,
  recordOffset: number,
  path: string,
  seed: bigint,
  parentOffset: number,
  innerParentOffset: number,
  contentOffset: number,
): void {
  const pathBuf = Buffer.from(path, 'utf8');
  const blob = Buffer.concat([
    packU64le(pathHashSync(path, seed)),
    packU64le(pathBuf.length),
    pathBuf,
    packU64le(parentOffset),
    packU64le(innerParentOffset),
    packU64le(contentOffset),
  ]);
  image.write(recordOffset, blob.toString('binary'));
}

export function insertIndexRecord(
  image: Image,
  clusters: ClustersBlock,
  superblock: Superblock,
  path: string,
  parentOffset: number,
  childOffset: number,
  contentOffset: number,
): Superblock {
  if (superblock.indexPageOffset === 0) return superblock;
  const header = readIndexHeader(imageReader(image), superblock.indexPageOffset, clusters);
  const hashValue = pathHashSync(path, header.pathHashSeed);
  const recordOffset = allocateIndexRecord(image, clusters, superblock, path);
  writeIndexRecord(
    image,
    recordOffset,
    path,
    header.pathHashSeed,
    parentOffset,
    childOffset - parentOffset,
    contentOffset,
  );
  const buckets = readAllBuckets(image, clusters, superblock.indexPageOffset, header.bucketCount);
  buckets.push({ hash: hashValue, recordOffset });
  buckets.sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
  return rewriteIndexBuckets(image, clusters, superblock, buckets);
}

export function removeIndexRecord(
  image: Image,
  clusters: ClustersBlock,
  superblock: Superblock,
  path: string,
): Superblock {
  if (superblock.indexPageOffset === 0) return superblock;
  const header = readIndexHeader(imageReader(image), superblock.indexPageOffset, clusters);
  const hashValue = pathHashSync(path, header.pathHashSeed);
  const buckets = readAllBuckets(image, clusters, superblock.indexPageOffset, header.bucketCount)
    .filter((b) => b.hash !== hashValue);
  return rewriteIndexBuckets(image, clusters, superblock, buckets);
}

function rewriteIndexBuckets(
  image: Image,
  clusters: ClustersBlock,
  superblock: Superblock,
  buckets: Array<{ hash: bigint; recordOffset: number }>,
): Superblock {
  let sb = writeAllBuckets(image, clusters, superblock, superblock.indexPageOffset, buckets);
  const page = readPageView(imageReader(image), sb.indexPageOffset, clusters);
  image.write(page.contentOffset + 12, packU64le(buckets.length).toString('binary'));
  if (buckets.length === 0) {
    image.write(page.contentOffset + 20, packU64le(0).toString('binary'));
    image.write(page.contentOffset + 28, packU64le(0).toString('binary'));
    return sb;
  }
  image.write(page.contentOffset + 20, packU64le(buckets[0].hash).toString('binary'));
  image.write(page.contentOffset + 28, packU64le(buckets[buckets.length - 1].hash).toString('binary'));
  return sb;
}
