export const MAGIC = 'UFSR';
export const FORMAT_VERSION = 1;
export const SUPERBLOCK_SIZE = 56;
export const CLUSTERS_OFFSET = 56;
export const FREE_LIST_REGION_SIZE = 8_388_608;
export const INDEX_HEADER_SIZE = 36;
export const BUCKET_SIZE = 16;
export const FREE_RANGE_SIZE = 16;
export const CHILD_FIXED_SIZE = 47;
export const TYPE_INDEX_SORTED_HASH = 0;
export const DEFAULT_CLUSTERS = '8.16;2.4';

export enum PageType {
  Dir = 0,
  File = 1,
  Symlink = 2,
}

export enum ChildType {
  Dir = 0,
  File = 1,
  Symlink = 2,
}

export function readU8(buf: Buffer, offset: number): number {
  return buf.readUInt8(offset);
}

export function readU16(buf: Buffer, offset: number): number {
  return buf.readUInt16LE(offset);
}

export function readU32(buf: Buffer, offset: number): number {
  return buf.readUInt32LE(offset);
}

export function readU64(buf: Buffer, offset: number): bigint {
  return buf.readBigUInt64LE(offset);
}

export function writeU8(buf: Buffer, offset: number, value: number): void {
  buf.writeUInt8(value, offset);
}

export function writeU16(buf: Buffer, offset: number, value: number): void {
  buf.writeUInt16LE(value, offset);
}

export function writeU32(buf: Buffer, offset: number, value: number): void {
  buf.writeUInt32LE(value, offset);
}

export function writeU64(buf: Buffer, offset: number, value: bigint | number): void {
  buf.writeBigUInt64LE(BigInt(value), offset);
}

export function readBytes(buf: Buffer, offset: number, length: number): Buffer {
  return buf.subarray(offset, offset + length);
}

export function readString(buf: Buffer, offset: number, length: number): string {
  return readBytes(buf, offset, length).toString('utf8');
}
