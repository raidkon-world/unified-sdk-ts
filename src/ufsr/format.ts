import {
  CLUSTERS_OFFSET,
  FREE_LIST_REGION_SIZE,
  FORMAT_VERSION,
  MAGIC,
  SUPERBLOCK_SIZE,
  readU32,
  readU64,
  writeU32,
  writeU64,
} from './binary.js';

export interface Superblock {
  rootPageOffset: number;
  indexPageOffset: number;
  clustersLength: number;
  freeDirsClusterOffset: number;
  freeFilesClusterOffset: number;
  size: number;
}

export function parseSuperblock(buf: Buffer): Superblock {
  const magic = buf.toString('utf8', 0, 4);
  if (magic !== MAGIC) throw new Error(`invalid UFSR magic: ${magic}`);
  const version = readU32(buf, 4);
  if (version !== FORMAT_VERSION) throw new Error(`unsupported UFSR version: ${version}`);
  return {
    rootPageOffset: Number(readU64(buf, 8)),
    indexPageOffset: Number(readU64(buf, 16)),
    clustersLength: Number(readU64(buf, 24)),
    freeDirsClusterOffset: Number(readU64(buf, 32)),
    freeFilesClusterOffset: Number(readU64(buf, 40)),
    size: Number(readU64(buf, 48)),
  };
}

export function writeSuperblock(image: { write(offset: number, bytes: string): void }, sb: Superblock): void {
  const buf = Buffer.alloc(SUPERBLOCK_SIZE);
  buf.write(MAGIC, 0);
  writeU32(buf, 4, FORMAT_VERSION);
  writeU64(buf, 8, sb.rootPageOffset);
  writeU64(buf, 16, sb.indexPageOffset);
  writeU64(buf, 24, sb.clustersLength);
  writeU64(buf, 32, sb.freeDirsClusterOffset);
  writeU64(buf, 40, sb.freeFilesClusterOffset);
  writeU64(buf, 48, sb.size);
  image.write(0, buf.toString('binary'));
}

export function withSuperblockSize(sb: Superblock, size: number): Superblock {
  return { ...sb, size };
}

export function withIndexPageOffset(sb: Superblock, offset: number): Superblock {
  return { ...sb, indexPageOffset: offset };
}

export function dataRegionStart(superblock: Superblock): number {
  return superblock.freeFilesClusterOffset + FREE_LIST_REGION_SIZE;
}

export function clustersBlockOffset(): number {
  return CLUSTERS_OFFSET;
}

export function expectedFreeDirsOffset(clustersLength: number): number {
  return SUPERBLOCK_SIZE + clustersLength;
}

export function expectedFreeFilesOffset(clustersLength: number): number {
  return expectedFreeDirsOffset(clustersLength) + FREE_LIST_REGION_SIZE;
}

export function expectedDataRegionStart(clustersLength: number): number {
  return expectedFreeFilesOffset(clustersLength) + FREE_LIST_REGION_SIZE;
}
