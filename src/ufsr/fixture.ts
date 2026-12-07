import fs from 'node:fs';
import {
  CHILD_FIXED_SIZE,
  ChildType,
  CLUSTERS_OFFSET,
  FREE_LIST_REGION_SIZE,
  SUPERBLOCK_SIZE,
  writeU32,
  writeU64,
  writeU8,
} from './binary.js';
import { parseClustersBlock } from './clusters.js';
import { childRecordSize } from './directory.js';
import { writeSuperblock } from './format.js';
import { BufferImage } from './image.js';
import { pageHeaderSize, encodeFirstPage, writePage } from './pageLayout.js';
import { initPathHash, pathHashSync } from './pathIndex.js';
import { packU64le } from './wire.js';

const EXAMPLE_SIZE = 0x01001470;
const ROOT_OFFSET = 0x0100003F;
const HELLO_PAGE_OFFSET = 0x0100043F;
const INDEX_PAGE_OFFSET = 0x01000C3F;
const INDEX_RECORD_OFFSET = 0x0100143F;
const PATH_HASH_SEED = 0x1234567890ABCDEFn;

export function buildExampleImage(): Buffer {
  const buf = Buffer.alloc(EXAMPLE_SIZE);
  const clustersText = '1.4;2.4';
  const clustersLength = clustersText.length;

  buf.write('UFSR', 0);
  writeU32(buf, 4, 2);
  writeU64(buf, 8, ROOT_OFFSET);
  writeU64(buf, 16, INDEX_PAGE_OFFSET);
  writeU64(buf, 24, clustersLength);
  writeU64(buf, 32, SUPERBLOCK_SIZE + clustersLength);
  writeU64(buf, 40, SUPERBLOCK_SIZE + clustersLength + FREE_LIST_REGION_SIZE);
  writeU64(buf, 48, EXAMPLE_SIZE);
  buf.write(clustersText, SUPERBLOCK_SIZE);

  const clusters = parseClustersBlock(Buffer.from(clustersText));
  const dun = clusters.dirTypeBytes();
  const fun = clusters.fileTypeBytes();

  // Root directory page (1 KiB)
  writeU8(buf, ROOT_OFFSET, 0);
  writeU8(buf, ROOT_OFFSET + 1, 0);
  writeU64(buf, ROOT_OFFSET + 1 + dun, 0);
  const rootContent = ROOT_OFFSET + 1 + dun + 8;
  writeU64(buf, rootContent, 0);
  const childOffset = ROOT_OFFSET + 1 + dun + 8 + 16;
  writeU64(buf, rootContent + 8, childOffset + 57);

  const helloChild = {
    type: ChildType.File,
    name: 'hello.txt',
    size: 3,
    contentOffset: HELLO_PAGE_OFFSET,
    mode: 0o644,
  } as const;
  writeU8(buf, childOffset, ChildType.File);
  writeU32(buf, childOffset + 17, helloChild.mode);
  writeU32(buf, childOffset + 25, Buffer.byteLength(helloChild.name, 'utf8'));
  writeU64(buf, childOffset + 29, helloChild.size);
  writeU8(buf, childOffset + 37, 0);
  buf.writeUInt16LE(1, childOffset + 37 + fun);
  writeU64(buf, childOffset + 39 + fun, helloChild.contentOffset);
  buf.write(helloChild.name, childOffset + CHILD_FIXED_SIZE + fun);

  // hello.txt payload page (2 KiB)
  writeU8(buf, HELLO_PAGE_OFFSET, 1);
  writeU8(buf, HELLO_PAGE_OFFSET + 1, 0);
  writeU64(buf, HELLO_PAGE_OFFSET + 1 + fun, 0);
  buf.write('Hi\n', HELLO_PAGE_OFFSET + 1 + fun + 8);

  // Index file page (2 KiB)
  writeU8(buf, INDEX_PAGE_OFFSET, 1);
  writeU8(buf, INDEX_PAGE_OFFSET + 1, 0);
  writeU64(buf, INDEX_PAGE_OFFSET + 1 + fun, 0);
  const indexContent = INDEX_PAGE_OFFSET + 1 + fun + 8;
  writeU8(buf, indexContent, 0);
  writeU64(buf, indexContent + 4, PATH_HASH_SEED);
  writeU64(buf, indexContent + 12, 1);
  const hash = pathHashSync('hello.txt', PATH_HASH_SEED);
  writeU64(buf, indexContent + 20, hash);
  writeU64(buf, indexContent + 28, hash);
  writeU64(buf, indexContent + 36, hash);
  writeU64(buf, indexContent + 44, INDEX_RECORD_OFFSET);

  const pathBytes = Buffer.from('hello.txt', 'utf8');
  writeU64(buf, INDEX_RECORD_OFFSET, hash);
  writeU64(buf, INDEX_RECORD_OFFSET + 8, pathBytes.length);
  pathBytes.copy(buf, INDEX_RECORD_OFFSET + 16);
  writeU64(buf, INDEX_RECORD_OFFSET + 16 + pathBytes.length, ROOT_OFFSET);
  writeU64(buf, INDEX_RECORD_OFFSET + 24 + pathBytes.length, childOffset - ROOT_OFFSET);
  writeU64(buf, INDEX_RECORD_OFFSET + 32 + pathBytes.length, HELLO_PAGE_OFFSET);

  void childRecordSize({ type: ChildType.File, name: helloChild.name }, clusters);
  return buf;
}

export async function buildExampleImageAsync(): Promise<Buffer> {
  await initPathHash();
  return buildExampleImage();
}

export function buildEmptyImage(imagePath: string): void {
  fs.writeFileSync(imagePath, buildEmptyImageSync());
}

export function buildEmptyImageSync(): Buffer {
  const clustersText = '1.4;2.4';
  const clusters = parseClustersBlock(Buffer.from(clustersText, 'utf8'));
  const clustersLen = clustersText.length;
  const freeDirs = CLUSTERS_OFFSET + clustersLen;
  const freeFiles = freeDirs + FREE_LIST_REGION_SIZE;
  const dataStart = freeFiles + FREE_LIST_REGION_SIZE;
  const rootOffset = dataStart;
  const imageSize = rootOffset + clusters.pageSizeBytes(0, 0);
  const image = BufferImage.fromBuffer(Buffer.alloc(imageSize), '', true);
  writeSuperblock(image, {
    rootPageOffset: rootOffset,
    indexPageOffset: 0,
    clustersLength: clustersLen,
    freeDirsClusterOffset: freeDirs,
    freeFilesClusterOffset: freeFiles,
    size: imageSize,
  });
  image.write(CLUSTERS_OFFSET, clustersText);
  const headerSize = pageHeaderSize(0, clusters, false);
  const endOffset = rootOffset + headerSize + 16;
  const dirHeader = Buffer.concat([packU64le(0), packU64le(endOffset)]);
  writePage(image, rootOffset, encodeFirstPage(0, 0, clusters, 0, dirHeader));
  return image.readBuffer(0, image.size());
}

export const EXAMPLE_OFFSETS = {
  size: EXAMPLE_SIZE,
  root: ROOT_OFFSET,
  helloPage: HELLO_PAGE_OFFSET,
  indexPage: INDEX_PAGE_OFFSET,
  indexRecord: INDEX_RECORD_OFFSET,
};
