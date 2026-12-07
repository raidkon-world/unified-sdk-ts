import type { ClustersBlock } from './clusters.js';
import { ChildType, readU32, readU8 } from './binary.js';
import { childRecordSize, parseChildRecord, type ChildRecord } from './directory.js';
import type { Image } from './image.js';
import { concatBuffers, packU, packU16le, packU32le, packU64le, packU8 } from './wire.js';

export function readChildRecord(image: Image, clusters: ClustersBlock, offset: number): ChildRecord {
  const flags = readU8(Buffer.from(image.read(offset, 1), 'binary'), 0);
  const childType = flags & 3;
  const typeBytes = childType === ChildType.Dir ? clusters.dirTypeBytes() : clusters.fileTypeBytes();
  const totalPrefix = 47 + typeBytes;
  const body = Buffer.from(image.read(offset, totalPrefix), 'binary');
  const nameSize = readU32(body, 25);
  const full = Buffer.from(image.read(offset, totalPrefix + nameSize), 'binary');
  return parseChildRecord(full, offset, clusters);
}

export function encodeChildRecord(
  clusters: ClustersBlock,
  childType: ChildType,
  mode: number,
  uid: number,
  gid: number,
  name: string,
  size: number,
  clusterType: number,
  pages: number,
  contentOffset: number,
  now = Math.floor(Date.now() / 1000),
): Buffer {
  const typeBytes = childType === ChildType.Dir ? clusters.dirTypeBytes() : clusters.fileTypeBytes();
  const bits = childType === ChildType.Dir ? clusters.dunBits : clusters.funBits;
  const nameBuf = Buffer.from(name, 'utf8');
  return concatBuffers(
    packU8(childType & 3),
    packU32le(now),
    packU32le(now),
    packU32le(now),
    packU32le(now),
    packU32le(mode),
    packU16le(uid),
    packU16le(gid),
    packU32le(nameBuf.length),
    packU64le(size),
    packU(bits, clusterType),
    packU16le(pages),
    packU64le(contentOffset),
    nameBuf,
  );
}

export function encodeChildState(clusters: ClustersBlock, child: ChildRecord, deleted = false): Buffer {
  const flags = (child.type & 3) | (deleted ? 4 : 0);
  const typeBytes = child.type === ChildType.Dir ? clusters.dirTypeBytes() : clusters.fileTypeBytes();
  const bits = child.type === ChildType.Dir ? clusters.dunBits : clusters.funBits;
  const nameBuf = Buffer.from(child.name, 'utf8');
  return concatBuffers(
    packU8(flags),
    packU32le(child.createAt),
    packU32le(child.lastUpdateAt),
    packU32le(child.atime),
    packU32le(child.ctime),
    packU32le(child.mode),
    packU16le(child.uid),
    packU16le(child.gid),
    packU32le(nameBuf.length),
    packU64le(child.size),
    packU(bits, child.clusterType),
    packU16le(child.pages),
    packU64le(child.contentOffset),
    nameBuf,
  );
}

export function childSizeBytes(clusters: ClustersBlock, childType: ChildType, name: string): number {
  return childRecordSize({ type: childType, name }, clusters);
}

export function patchChildDeleted(image: Image, offset: number, deleted: boolean): void {
  const flags = readU8(Buffer.from(image.read(offset, 1), 'binary'), 0);
  const next = deleted ? flags | 4 : flags & ~4;
  image.write(offset, packU8(next).toString('binary'));
}

export function patchChildTimes(
  image: Image,
  offset: number,
  opts: { mtime?: number; atime?: number; ctime?: number },
): void {
  if (opts.mtime !== undefined) image.write(offset + 5, packU32le(opts.mtime).toString('binary'));
  if (opts.atime !== undefined) image.write(offset + 9, packU32le(opts.atime).toString('binary'));
  if (opts.ctime !== undefined) image.write(offset + 13, packU32le(opts.ctime).toString('binary'));
}

export function patchChildModeOwner(
  image: Image,
  offset: number,
  opts: { mode?: number; uid?: number; gid?: number },
): void {
  if (opts.mode !== undefined) image.write(offset + 17, packU32le(opts.mode).toString('binary'));
  if (opts.uid !== undefined) image.write(offset + 21, packU16le(opts.uid).toString('binary'));
  if (opts.gid !== undefined) image.write(offset + 23, packU16le(opts.gid).toString('binary'));
}

export function patchChildPayloadMeta(
  image: Image,
  clusters: ClustersBlock,
  offset: number,
  size: number,
  clusterType: number,
  pages: number,
  contentOffset: number,
): void {
  const child = readChildRecord(image, clusters, offset);
  const now = Math.floor(Date.now() / 1000);
  const updated: ChildRecord = {
    ...child,
    lastUpdateAt: now,
    ctime: now,
    size,
    clusterType,
    pages,
    contentOffset,
  };
  image.write(offset, encodeChildState(clusters, updated, child.deleted).toString('binary'));
}
