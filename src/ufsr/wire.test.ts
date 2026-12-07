import { describe, expect, it } from 'vitest';
import {
  basename,
  depth,
  dirname,
  fromInternal,
  joinInternal,
  normInternal,
  toInternal,
} from './paths.js';
import {
  dataRegionStart,
  expectedDataRegionStart,
  expectedFreeDirsOffset,
  expectedFreeFilesOffset,
  parseSuperblock,
} from './format.js';
import { parseClustersBlock, readClusterType } from './clusters.js';
import { buildExampleImageAsync, initPathHash } from './index.js';
import { BufferImage, asReader } from './image.js';
import { readPageView, readPayloadRange } from './pages.js';
import { findChildByName, listChildren, resolveViaTree } from './directory.js';
import { readIndexHeader, readIndexRecord, resolveViaIndex } from './pathIndex.js';
import { ContentStream } from './contentStream.js';
import { unresolvePath, dispatchPath } from '../fs/dispatch.js';
import { AliasRegistry } from '../fs/registry.js';

describe('ufsr wire helpers', () => {
  it('normalizes internal paths', () => {
    expect(normInternal('/a/./b/../c/')).toBe('a/c');
    expect(normInternal('.')).toBe('');
    expect(dirname('a/b/c')).toBe('a/b');
    expect(basename('a/b/c')).toBe('c');
    expect(joinInternal('a', 'b')).toBe('a/b');
    expect(joinInternal('', 'b')).toBe('b');
    expect(depth('a/b')).toBe(2);
    expect(toInternal('/app', '/app/x')).toBe('x');
    expect(toInternal('/app', '/other')).toBeNull();
    expect(fromInternal('/app', 'x')).toBe('/app/x');
    expect(fromInternal('/app', '')).toBe('/app');
  });

  it('parses clusters and format helpers', async () => {
    const image = await buildExampleImageAsync();
    const sb = parseSuperblock(image);
    const clusters = parseClustersBlock(image.subarray(56, 56 + sb.clustersLength));
    expect(clusters.pageSizeBytes(0, 0)).toBe(1024);
    expect(clusters.pageSizeBytes(1, 0)).toBe(2048);
    expect(readClusterType(Buffer.from([3]), 0, 1)).toBe(3);
    expect(expectedFreeDirsOffset(sb.clustersLength)).toBe(63);
    expect(expectedFreeFilesOffset(sb.clustersLength)).toBe(0x80003f);
    expect(expectedDataRegionStart(sb.clustersLength)).toBe(0x100003f);
    expect(dataRegionStart(sb)).toBeGreaterThan(0);
  });

  it('reads pages, directory, and index structures', async () => {
    await initPathHash();
    const image = await buildExampleImageAsync();
    const sb = parseSuperblock(image);
    const clusters = parseClustersBlock(image.subarray(56, 56 + sb.clustersLength));
    const reader = asReader(BufferImage.fromBuffer(image));

    const rootPage = readPageView(reader, sb.rootPageOffset, clusters);
    expect(rootPage.pageType).toBe(0);
    expect(rootPage.contentSize).toBeGreaterThan(0);

    const child = findChildByName(reader, sb.rootPageOffset, clusters, 'hello.txt');
    expect(child?.name).toBe('hello.txt');
    expect(listChildren(reader, sb.rootPageOffset, clusters).length).toBe(1);
    expect(resolveViaTree(reader, sb.rootPageOffset, clusters, 'hello.txt')?.name).toBe('hello.txt');
    expect(resolveViaTree(reader, sb.rootPageOffset, clusters, 'missing')).toBeNull();

    const header = readIndexHeader(reader, sb.indexPageOffset, clusters);
    expect(header.bucketCount).toBe(1);
    const record = resolveViaIndex(reader, sb.indexPageOffset, clusters, 'hello.txt');
    expect(record?.path).toBe('hello.txt');
    expect(readIndexRecord(reader, record!.offset).contentOffset).toBeGreaterThan(0);
    expect(resolveViaIndex(reader, sb.indexPageOffset, clusters, 'nope')).toBeNull();

    const payload = readPayloadRange(reader, clusters, child!.contentOffset, child!.size);
    expect(payload.toString()).toBe('Hi\n');
  });

  it('ContentStream read-only and writable modes', () => {
    const ro = new ContentStream(Buffer.from('x'), 'ufsr://ro');
    expect(ro.write('nope')).toBe(0);
    expect(ro.isWritable()).toBe(false);
    ro.seek(0, 2);
    ro.close();

    let persisted = Buffer.alloc(0);
    const stream = new ContentStream(Buffer.from('abc'), 'ufsr://x', (data) => {
      persisted = Buffer.from(data);
    });
    expect(stream.seek(1)).toBe(1);
    expect(Buffer.from(stream.read(2) as Buffer).toString()).toBe('bc');
    stream.write('z');
    stream.close();
    expect(persisted.length).toBeGreaterThan(0);
    expect(stream.isClosed()).toBe(true);
    expect(stream.read(1)).toEqual(Buffer.alloc(0));
  });

  it('rejects invalid superblock and clusters', () => {
    expect(() => parseSuperblock(Buffer.from('BAD'))).toThrow();
    expect(() => parseClustersBlock(Buffer.from('bad'))).toThrow();
  });

  it('dispatch unresolve handles alias mapping', () => {
    AliasRegistry.clear();
    AliasRegistry.register('/app', 'vfs:///bundle');
    expect(dispatchPath('/app/x').streamPath).toBe('vfs:///bundle/x');
    expect(unresolvePath('vfs:///bundle/x')).toBe('/app/x');
    expect(unresolvePath('/plain')).toBe('/plain');
    AliasRegistry.clear();
  });
});
