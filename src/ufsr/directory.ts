import { readClusterType, type ClustersBlock } from './clusters.js';
import {
  CHILD_FIXED_SIZE,
  ChildType,
  PageType,
  readString,
  readU32,
  readU64,
  readU8,
} from './binary.js';
import { type ImageReader, readPageView } from './pages.js';

export interface DirectoryHeader {
  parentPath: string;
  endOffset: number;
  childrenStart: number;
}

export interface ChildRecord {
  offset: number;
  type: ChildType;
  deleted: boolean;
  createAt: number;
  lastUpdateAt: number;
  atime: number;
  ctime: number;
  mode: number;
  uid: number;
  gid: number;
  name: string;
  size: number;
  clusterType: number;
  pages: number;
  contentOffset: number;
}

function childTypeBytes(type: ChildType, clusters: ClustersBlock): number {
  return type === ChildType.Dir ? clusters.dirTypeBytes() : clusters.fileTypeBytes();
}

export function parseChildRecord(buf: Buffer, offset: number, clusters: ClustersBlock): ChildRecord {
  const flags = readU8(buf, 0);
  const type = (flags & 3) as ChildType;
  const deleted = ((flags >> 2) & 1) === 1;
  const createAt = readU32(buf, 1);
  const lastUpdateAt = readU32(buf, 5);
  const atime = readU32(buf, 9);
  const ctime = readU32(buf, 13);
  const mode = readU32(buf, 17);
  const uid = buf.readUInt16LE(21);
  const gid = buf.readUInt16LE(23);
  const nameSize = readU32(buf, 25);
  const size = Number(readU64(buf, 29));
  const n = childTypeBytes(type, clusters);
  const clusterType = readClusterType(buf, 37, n);
  const pages = buf.readUInt16LE(37 + n);
  const contentOffset = Number(readU64(buf, 39 + n));
  const name = readString(buf, 47 + n, nameSize);
  return {
    offset,
    type,
    deleted,
    createAt,
    lastUpdateAt,
    atime,
    ctime,
    mode,
    uid,
    gid,
    name,
    size,
    clusterType,
    pages,
    contentOffset,
  };
}

export function childRecordSize(record: Pick<ChildRecord, 'type' | 'name'>, clusters: ClustersBlock): number {
  return CHILD_FIXED_SIZE + childTypeBytes(record.type, clusters) + Buffer.byteLength(record.name, 'utf8');
}

export function readDirectoryHeader(image: ImageReader, pageOffset: number, clusters: ClustersBlock): DirectoryHeader {
  const page = readPageView(image, pageOffset, clusters);
  if (page.pageType !== PageType.Dir) throw new Error('not a directory page');
  const content = image.read(page.contentOffset, page.contentSize);
  const parentPathSize = Number(readU64(content, 0));
  const parentPath = parentPathSize > 0 ? readString(content, 8, parentPathSize) : '';
  const endOffset = Number(readU64(content, 8 + parentPathSize));
  const childrenStart = page.contentOffset + 16 + parentPathSize;
  return { parentPath, endOffset, childrenStart };
}

export function listChildren(
  image: ImageReader,
  dirPageOffset: number,
  clusters: ClustersBlock,
): ChildRecord[] {
  const header = readDirectoryHeader(image, dirPageOffset, clusters);
  const out: ChildRecord[] = [];
  let pageOffset = dirPageOffset;

  while (pageOffset !== 0) {
    const page = readPageView(image, pageOffset, clusters);
    const dirHeader = pageOffset === dirPageOffset ? header : null;
    const childrenStart = dirHeader ? dirHeader.childrenStart : page.contentOffset;
    const childrenEnd = dirHeader ? Math.min(dirHeader.endOffset, page.contentOffset + page.contentSize) : page.contentOffset + page.contentSize;
    let cursor = childrenStart;
    while (cursor < childrenEnd) {
      if (childrenEnd - cursor < 37) break;
      const flags = readU8(image.read(cursor, 1), 0);
      const type = (flags & 3) as ChildType;
      const nameSize = readU32(image.read(cursor + 25, 4), 0);
      const n = childTypeBytes(type, clusters);
      const size = CHILD_FIXED_SIZE + n + nameSize;
      if (size <= 0 || cursor + size > childrenEnd) break;
      const raw = image.read(cursor, size);
      const child = parseChildRecord(raw, cursor, clusters);
      if (child.name === '') break;
      if (!child.deleted) out.push(child);
      cursor += size;
    }
    pageOffset = page.nextOffset;
  }

  return out;
}

export function findChildByName(
  image: ImageReader,
  dirPageOffset: number,
  clusters: ClustersBlock,
  name: string,
): ChildRecord | null {
  for (const child of listChildren(image, dirPageOffset, clusters)) {
    if (child.name === name) return child;
  }
  return null;
}

export function resolveViaTree(
  image: ImageReader,
  rootPageOffset: number,
  clusters: ClustersBlock,
  internalPath: string,
): ChildRecord | 'root' | null {
  const norm = internalPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (norm === '') return 'root';

  const segments = norm.split('/').filter(Boolean);
  let dirOffset = rootPageOffset;
  for (let i = 0; i < segments.length; i++) {
    const child = findChildByName(image, dirOffset, clusters, segments[i]);
    if (!child) return null;
    if (i === segments.length - 1) return child;
    if (child.type !== ChildType.Dir) return null;
    dirOffset = child.contentOffset;
  }
  return null;
}
