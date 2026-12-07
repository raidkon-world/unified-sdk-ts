import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  ChildType,
  CLUSTERS_OFFSET,
  DEFAULT_CLUSTERS,
  FREE_LIST_REGION_SIZE,
  INDEX_HEADER_SIZE,
  PageType,
  TYPE_INDEX_SORTED_HASH,
} from './binary.js';
import { parseClustersBlock, type ClustersBlock } from './clusters.js';
import {
  childSizeBytes,
  encodeChildRecord,
  readChildRecord,
} from './childRecord.js';
import { findChildByName, readDirectoryHeader } from './directory.js';
import type { Superblock } from './format.js';
import { parseSuperblock, writeSuperblock } from './format.js';
import { initFreeListSlots } from './freelist.js';
import type { Image } from './image.js';
import {
  packedChainChildrenEndOffset,
  planRecordChunks,
  sequentialPageCount,
  writeChainSequential,
  writeRecordChainSequential,
} from './indexBuckets.js';
import { pageHeaderSize, encodeFirstPage, encodeContinuationPage, writePage } from './pageLayout.js';
import { readPageView } from './pages.js';
import { planPayloadChain } from './payloadWriter.js';
import { basename, depth, dirname, normInternal } from './paths.js';
import { pathHashSync } from './pathIndex.js';
import { packU64le, packU8 } from './wire.js';

export interface RegistryEntry {
  getPath(): string;
  isDir(): boolean;
  getMode(): number;
  getUid(): number;
  getGid(): number;
  getSizeBytes(): number;
}

export interface RegistryFiles {
  all(): RegistryEntry[];
}

interface PackNode {
  dir: boolean;
  mode: number;
  uid: number;
  gid: number;
  size: number;
  data: Buffer;
  pages?: number;
  clusterType?: number;
}

function phpBootstrapPath(): string | null {
  const candidates = [
    path.normalize(path.join(import.meta.dirname, '..', '..', '..', 'php', 'tests', 'ufsr', 'bootstrap.php')),
    '/var/www/zetep/zetep-workspace/server/module-data-bridge/ext/raidkon-unified/sdk/php/tests/ufsr/bootstrap.php',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function packViaPhp(imagePath: string, registry: RegistryFiles): Superblock | null {
  const bootstrap = phpBootstrapPath();
  if (bootstrap === null) return null;
  try {
    execSync('php -v', { stdio: 'ignore' });
  } catch {
    return null;
  }
  const lines = [
    `<?php require ${JSON.stringify(bootstrap)};`,
    'use raidkon\\unified\\fs\\RegistryFiles;',
    'use raidkon\\unified\\fs\\provider\\ufsr\\UfsrFs;',
    `$fs = UfsrFs::fromFile(${JSON.stringify(imagePath)}, allowWrite: true);`,
    '$r = new RegistryFiles();',
  ];
  for (const entry of registry.all()) {
    const p = entry.getPath().replace(/'/g, "\\'");
    if (entry.isDir()) {
      lines.push(`$r->addDir('${p}', ${entry.getUid()}, ${entry.getGid()}, ${entry.getMode().toString(8)});`);
    } else {
      lines.push(`$r->addFile('${p}', ${entry.getUid()}, ${entry.getGid()}, ${entry.getMode().toString(8)}, ${entry.getSizeBytes()});`);
    }
  }
  lines.push('$fs->initRegistryFiles($r);');
  const scriptDir = path.dirname(imagePath) || '.';
  const script = path.join(scriptDir, 'pack.php');
  try {
    fs.writeFileSync(script, lines.join('\n'), 'utf8');
    const out = spawnSync('php', [script], { encoding: 'utf8' });
    if (out.status !== 0) return null;
    return parseSuperblock(fs.readFileSync(imagePath));
  } catch {
    return null;
  } finally {
    try {
      fs.unlinkSync(script);
    } catch {
      // ignore
    }
  }
}

export class ImagePacker {
  static pack(image: Image, registry: RegistryFiles): Superblock {
    const sb = packViaPhp(image.path(), registry);
    if (sb !== null) {
      image.refreshSize();
      return parseSuperblock(Buffer.from(image.read(0, 56), 'binary'));
    }
    const clusters = parseClustersBlock(Buffer.from(DEFAULT_CLUSTERS, 'utf8'));
    const seed = BigInt('0x1234567890ABCDEF');
    const packer = new ImagePacker(image, clusters, seed);
    packer.ingest(registry);
    packer.writeImage();
    return parseSuperblock(Buffer.from(image.read(0, 56), 'binary'));
  }

  private nodes: Record<string, PackNode> = {};

  constructor(
    private readonly image: Image,
    private readonly clusters: ClustersBlock,
    private readonly pathHashSeed: bigint,
  ) {}

  ingest(registry: RegistryFiles): void {
    this.nodes[''] = { dir: true, mode: 0o755, uid: 0, gid: 0, size: 0, data: Buffer.alloc(0) };
    const entries = [...registry.all()].sort((a, b) => {
      const da = depth(a.getPath());
      const db = depth(b.getPath());
      if (da !== db) return da - db;
      if (a.isDir() !== b.isDir()) return a.isDir() ? -1 : 1;
      return a.getPath().localeCompare(b.getPath());
    });
    for (const entry of entries) {
      const p = normInternal(entry.getPath());
      if (p === '') continue;
      this.ensureParentDirs(p);
      this.nodes[p] = {
        dir: entry.isDir(),
        mode: entry.getMode(),
        uid: entry.getUid(),
        gid: entry.getGid(),
        size: entry.isDir() ? 0 : entry.getSizeBytes(),
        data: Buffer.alloc(0),
      };
    }
  }

  private ensureParentDirs(pathKey: string): void {
    const parent = dirname(pathKey);
    if (parent && !this.nodes[parent]) {
      this.ensureParentDirs(parent);
      this.nodes[parent] = { dir: true, mode: 0o755, uid: 0, gid: 0, size: 0, data: Buffer.alloc(0) };
    }
  }

  private sortedPaths(): string[] {
    return Object.keys(this.nodes).sort((a, b) => {
      const da = depth(a);
      const db = depth(b);
      if (da !== db) return da - db;
      return a.localeCompare(b);
    });
  }

  writeImage(): void {
    const clustersRaw = Buffer.from(this.clusters.serialize(), 'utf8');
    const clustersLen = clustersRaw.length;
    const freeDirs = CLUSTERS_OFFSET + clustersLen;
    const freeFiles = freeDirs + FREE_LIST_REGION_SIZE;
    const dataStart = freeFiles + FREE_LIST_REGION_SIZE;
    const pageOffsets: Record<string, number> = {};
    let cursor = dataStart;

    for (const pathKey of this.sortedPaths()) {
      const node = this.nodes[pathKey];
      if (node.dir) {
        const [pageOffset, next] = this.writeDirectoryPage(pathKey, cursor);
        pageOffsets[pathKey] = pageOffset;
        cursor = next;
      } else {
        const [pageOffset, next, pages, clusterType] = this.writeFilePages(pathKey, cursor);
        pageOffsets[pathKey] = pageOffset;
        node.pages = pages;
        node.clusterType = clusterType;
        cursor = next;
      }
    }

    for (const pathKey of this.sortedPaths()) {
      if (!this.nodes[pathKey].dir) continue;
      this.rewriteDirectoryChildren(pathKey, pageOffsets);
    }

    const indexPaths = Object.keys(pageOffsets).filter((p) => p !== '');
    const [indexPageOffset, recordOffsets, nextCursor] = this.writeIndex(indexPaths, pageOffsets, cursor);
    cursor = nextCursor;
    for (const [pathKey, recordOffset] of Object.entries(recordOffsets)) {
      this.writeIndexRecord(recordOffset, pathKey, pageOffsets);
    }

    initFreeListSlots(this.image, this.clusters, freeDirs, freeFiles);
    this.image.write(CLUSTERS_OFFSET, clustersRaw.toString('binary'));
    const sb: Superblock = {
      rootPageOffset: pageOffsets[''],
      indexPageOffset,
      clustersLength: clustersLen,
      freeDirsClusterOffset: freeDirs,
      freeFilesClusterOffset: freeFiles,
      size: cursor,
    };
    writeSuperblock(this.image, sb);
    this.image.truncate(cursor);
    this.image.sync();
  }

  private directChildren(dirPath: string): string[] {
    const prefix = dirPath ? `${dirPath}/` : '';
    const children: string[] = [];
    for (const pathKey of Object.keys(this.nodes)) {
      if (pathKey === dirPath) continue;
      if (dirPath === '') {
        if (!pathKey.includes('/')) children.push(pathKey);
        continue;
      }
      if (pathKey.startsWith(prefix) && !pathKey.slice(prefix.length).includes('/')) {
        children.push(pathKey);
      }
    }
    children.sort();
    return children;
  }

  private placeholderChildRecords(dirPath: string): Buffer[] {
    return this.directChildren(dirPath).map((childPath) => {
      const childNode = this.nodes[childPath];
      const childName = basename(childPath);
      const childType = childNode.dir ? ChildType.Dir : ChildType.File;
      return encodeChildRecord(
        this.clusters,
        childType,
        childNode.mode,
        childNode.uid,
        childNode.gid,
        childName,
        childNode.size,
        0,
        1,
        0,
      );
    });
  }

  private writeDirectoryPage(dirPath: string, cursor: number): [number, number] {
    const childRecords = this.placeholderChildRecords(dirPath);
    const maxChildBytes = childRecords.reduce((max, r) => Math.max(max, r.length), 0);
    const parentPathB = Buffer.from(dirPath, 'utf8');
    const headerSize = pageHeaderSize(PageType.Dir, this.clusters, false);
    const dirHeaderSize = 16 + parentPathB.length;
    const clusterType = this.pickDirClusterForChildren(dirHeaderSize, maxChildBytes, childRecords);
    const dirPrefixPlaceholder = Buffer.concat([packU64le(parentPathB.length), parentPathB, packU64le(0)]);
    const chunks = planRecordChunks(this.clusters, PageType.Dir, clusterType, dirPrefixPlaceholder, childRecords);
    const endOffset = packedChainChildrenEndOffset(
      this.clusters,
      PageType.Dir,
      clusterType,
      cursor,
      dirPrefixPlaceholder.length,
      chunks,
    );
    const dirPrefix = Buffer.concat([packU64le(parentPathB.length), parentPathB, packU64le(endOffset)]);
    return writeRecordChainSequential(
      this.image,
      this.clusters,
      PageType.Dir,
      clusterType,
      cursor,
      dirPrefix,
      childRecords,
    );
  }

  private pickDirClusterForChildren(
    dirHeaderSize: number,
    maxChildBytes: number,
    childRecords: Buffer[],
  ): number {
    const totalChildren = childRecords.reduce((sum, r) => sum + r.length, 0);
    const headerSize = pageHeaderSize(PageType.Dir, this.clusters, false);
    const contHeader = pageHeaderSize(PageType.Dir, this.clusters, true);
    const last = this.clusters.dirSizesKib.length - 1;
    for (let index = 0; index <= last; index++) {
      const pageSize = this.clusters.pageSizeBytes(PageType.Dir, index);
      const firstCap = pageSize - headerSize - dirHeaderSize;
      const contCap = pageSize - contHeader;
      if (maxChildBytes <= contCap && (firstCap >= maxChildBytes || totalChildren === 0)) return index;
    }
    throw new Error(`directory children exceed cluster capacity: max child ${maxChildBytes}`);
  }

  private writeFilePages(pathKey: string, cursor: number): [number, number, number, number] {
    const node = this.nodes[pathKey];
    const plan = planPayloadChain(this.clusters, PageType.File, node.size);
    const clusterType = plan.clusterType;
    const pageSize = this.clusters.pageSizeBytes(PageType.File, clusterType);
    const pages = plan.pages;
    const offsets = Array.from({ length: pages }, (_, i) => cursor + i * pageSize);
    const chainStart = offsets[0];
    for (let i = 0; i < pages; i++) {
      const nextOff = i + 1 < pages ? offsets[i + 1] : 0;
      const page = i === 0
        ? encodeFirstPage(PageType.File, clusterType, this.clusters, nextOff, Buffer.alloc(0))
        : encodeContinuationPage(chainStart, this.clusters, PageType.File, clusterType, nextOff, Buffer.alloc(0));
      writePage(this.image, offsets[i], page);
    }
    return [offsets[0], cursor + pages * pageSize, pages, clusterType];
  }

  private rewriteDirectoryChildren(dirPath: string, pageOffsets: Record<string, number>): void {
    const pageOffset = pageOffsets[dirPath];
    const reader = {
      read: (o: number, l: number) => Buffer.from(this.image.read(o, l), 'binary'),
      size: () => this.image.size(),
    };
    const header = readDirectoryHeader(reader, pageOffset, this.clusters);
    const firstPage = readPageView(reader, pageOffset, this.clusters);
    const childRecords = this.placeholderChildRecords(dirPath);
    const dirPrefix = Buffer.concat([
      packU64le(Buffer.byteLength(header.parentPath, 'utf8')),
      Buffer.from(header.parentPath, 'utf8'),
      packU64le(header.endOffset),
    ]);
    const chunks = planRecordChunks(this.clusters, PageType.Dir, firstPage.clusterType, dirPrefix, childRecords);
    const children = this.directChildren(dirPath);
    let childIndex = 0;
    let pageCursor = pageOffset;
    let chunkIndex = 0;
    while (pageCursor !== 0 && childIndex < children.length) {
      const page = readPageView(reader, pageCursor, this.clusters);
      const regionStart = chunkIndex === 0 ? header.childrenStart : page.contentOffset;
      const chunkLen = chunkIndex < chunks.length ? chunks[chunkIndex].length : 0;
      const regionEnd = regionStart + chunkLen;
      let offset = regionStart;
      while (offset < regionEnd && childIndex < children.length) {
        const childPath = children[childIndex];
        const childNode = this.nodes[childPath];
        const child = readChildRecord(this.image, this.clusters, offset);
        let pages = 1;
        let clusterType = 0;
        if (childNode.dir) {
          const dirHeaderSize = 16 + Buffer.byteLength(childPath, 'utf8');
          clusterType = this.clusters.pickDirCluster(
            dirHeaderSize,
            pageHeaderSize(PageType.Dir, this.clusters, false),
          );
        } else {
          const filePlan = planPayloadChain(this.clusters, PageType.File, childNode.size);
          pages = filePlan.pages;
          clusterType = filePlan.clusterType;
        }
        const encoded = encodeChildRecord(
          this.clusters,
          child.type,
          child.mode,
          child.uid,
          child.gid,
          child.name,
          child.size,
          clusterType,
          pages,
          pageOffsets[childPath],
        );
        this.image.write(offset, encoded.toString('binary'));
        offset += encoded.length;
        childIndex++;
      }
      if (childIndex >= children.length) break;
      if (page.nextOffset === 0) {
        throw new Error(`directory child does not fit during pack rewrite: ${children[childIndex]}`);
      }
      pageCursor = page.nextOffset;
      chunkIndex++;
    }
    if (childIndex < children.length) {
      throw new Error(`directory children incomplete during pack rewrite: ${dirPath}`);
    }
  }

  private writeIndex(
    paths: string[],
    pageOffsets: Record<string, number>,
    cursor: number,
  ): [number, Record<string, number>, number] {
    const buckets = paths
      .map((pathKey) => ({ hash: pathHashSync(pathKey, this.pathHashSeed), path: pathKey }))
      .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
    const indexPageOffset = cursor;
    const clusterType = this.clusters.pickFileCluster(
      INDEX_HEADER_SIZE + buckets.length * 16,
      pageHeaderSize(PageType.File, this.clusters, false),
    );
    const indexPageSize = this.clusters.pageSizeBytes(PageType.File, clusterType);
    const indexPages = sequentialPageCount(
      this.clusters,
      PageType.File,
      clusterType,
      INDEX_HEADER_SIZE,
      buckets.length * 16,
    );
    let recordCursor = indexPageOffset + indexPages * indexPageSize;
    const recordOffsets: Record<string, number> = {};
    for (const bucket of buckets) {
      recordOffsets[bucket.path] = recordCursor;
      recordCursor += 40 + Buffer.byteLength(bucket.path, 'utf8');
    }
    const minHash = buckets[0]?.hash ?? 0n;
    const maxHash = buckets[buckets.length - 1]?.hash ?? 0n;
    const indexHeader = Buffer.concat([
      packU8(TYPE_INDEX_SORTED_HASH),
      Buffer.alloc(3),
      packU64le(this.pathHashSeed),
      packU64le(buckets.length),
      packU64le(minHash),
      packU64le(maxHash),
    ]);
    const bucketBlob = Buffer.concat(
      buckets.flatMap((b) => [packU64le(b.hash), packU64le(recordOffsets[b.path])]),
    );
    writeChainSequential(
      this.image,
      this.clusters,
      PageType.File,
      clusterType,
      indexPageOffset,
      indexHeader,
      bucketBlob,
    );
    return [indexPageOffset, recordOffsets, recordCursor];
  }

  private writeIndexRecord(recordOffset: number, pathKey: string, pageOffsets: Record<string, number>): void {
    const parent = dirname(pathKey);
    const parentOffset = pageOffsets[parent === '' ? '' : parent];
    const reader = {
      read: (o: number, l: number) => Buffer.from(this.image.read(o, l), 'binary'),
      size: () => this.image.size(),
    };
    const child = findChildByName(reader, parentOffset, this.clusters, basename(pathKey));
    if (!child) throw new Error(`packed child missing for index record: ${pathKey}`);
    const pathBuf = Buffer.from(pathKey, 'utf8');
    const blob = Buffer.concat([
      packU64le(pathHashSync(pathKey, this.pathHashSeed)),
      packU64le(pathBuf.length),
      pathBuf,
      packU64le(parentOffset),
      packU64le(child.offset - parentOffset),
      packU64le(pageOffsets[pathKey]),
    ]);
    this.image.write(recordOffset, blob.toString('binary'));
  }
}