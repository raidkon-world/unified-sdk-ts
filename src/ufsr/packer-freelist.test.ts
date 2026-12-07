import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseClustersBlock } from './clusters.js';
import { parseSuperblock } from './format.js';
import { buildEmptyImage, buildEmptyImageSync, initPathHash } from './index.js';
import { BufferImage } from './image.js';
import { FreeListAllocator, SidecarLocks } from './freelist.js';
import { ImagePacker, packViaPhp, type RegistryEntry, type RegistryFiles } from './packer.js';
import { UfsrFs } from './ufsFs.js';

class TestRegistryEntry implements RegistryEntry {
  constructor(
    private readonly p: string,
    private readonly dir: boolean,
    private readonly size = 0,
  ) {}

  getPath(): string { return this.p; }
  isDir(): boolean { return this.dir; }
  getMode(): number { return this.dir ? 0o755 : 0o644; }
  getUid(): number { return 0; }
  getGid(): number { return 0; }
  getSizeBytes(): number { return this.size; }
}

class TestRegistry implements RegistryFiles {
  constructor(private readonly entries: RegistryEntry[]) {}
  all(): RegistryEntry[] { return this.entries; }
}

describe('ufsr write path', () => {
  beforeAll(async () => {
    await initPathHash();
  });

  it('freelist grow and allocate', () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ufsr-fl-'));
    const imagePath = path.join(baseDir, 'fl.ufsr');
    buildEmptyImage(imagePath);
    const image = BufferImage.fromFile(imagePath, true);
    const sb = parseSuperblock(image.readBuffer(0, 56));
    const clusters = parseClustersBlock(image.readBuffer(56, sb.clustersLength));
    const offset = FreeListAllocator.allocate(image, clusters, sb, 'file', 512);
    expect(offset).toBeGreaterThanOrEqual(sb.freeFilesClusterOffset + 8_388_608);
    const grown = FreeListAllocator.growImage(image, clusters, sb, 'file', 1024);
    expect(grown.size).toBeGreaterThan(sb.size);
    image.sync();
  });

  it('sidecar lock acquire and release', () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ufsr-lock-'));
    const imagePath = path.join(baseDir, 'lock.ufsr');
    buildEmptyImage(imagePath);
    const image = BufferImage.fromFile(imagePath, true);
    expect(SidecarLocks.acquireDirentLock(image, 4096)).toBe(true);
    SidecarLocks.releaseDirentLock(image, 4096);
    expect(SidecarLocks.acquireFreelistLock(image, 'files', 8192, 256)).toBe(true);
    SidecarLocks.releaseFreelistLock(image, 'files', 8192);
  });

  it('native packer builds image', () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ufsr-pack-'));
    const imagePath = path.join(baseDir, 'pack.ufsr');
    buildEmptyImage(imagePath);
    const image = BufferImage.fromFile(imagePath, true);
    const clusters = parseClustersBlock(Buffer.from('1.4;2.4', 'utf8'));
    const packer = new ImagePacker(image, clusters, 0x1234567890ABCDEFn);
    packer.ingest(new TestRegistry([
      new TestRegistryEntry('', true),
      new TestRegistryEntry('a.txt', false, 3),
    ]));
    packer.writeImage();
    const sb = parseSuperblock(image.readBuffer(0, 56));
    expect(sb.rootPageOffset).toBeGreaterThan(0);
    expect(sb.indexPageOffset).toBeGreaterThan(0);
  });

  it('mutator create delete with index', () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ufsr-mut-'));
    const imagePath = path.join(baseDir, 'mut.ufsr');
    buildEmptyImage(imagePath);
    const mount = '/mnt';
    const fsInstance = UfsrFs.fromFile(imagePath, mount, true);
    fsInstance.initRegistryFiles(new TestRegistry([new TestRegistryEntry('', true)]));
    expect(fsInstance.putContent(`${mount}/hello.txt`, 'data')).toBe(4);
    expect(fsInstance.getContent(`${mount}/hello.txt`)).toBe('data');
    expect(fsInstance.unlink(`${mount}/hello.txt`)).toBe(true);
    expect(fsInstance.getContent(`${mount}/hello.txt`)).toBeNull();
  });

  it('write roundtrip on temp ufsr', () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ufsr-rw-'));
    const imagePath = path.join(baseDir, 'rw.ufsr');
    fs.writeFileSync(imagePath, buildEmptyImageSync());
    const mount = '/app';
    const rw = UfsrFs.fromFile(imagePath, mount, true);
    rw.initRegistryFiles(new TestRegistry([new TestRegistryEntry('', true)]));
    expect(rw.mkdir(`${mount}/nested`)).toBe(true);
    expect(rw.putContent(`${mount}/nested/x.txt`, 'payload')).toBe(7);
    expect(rw.getContent(`${mount}/nested/x.txt`)).toBe('payload');
    expect(rw.setChmod(`${mount}/nested/x.txt`, 0o600)).toBe(true);
    expect(rw.touch(`${mount}/nested/x.txt`)).toBe(true);
  });

  it('pack via php when available', () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ufsr-php-'));
    const imagePath = path.join(baseDir, 'php-pack.ufsr');
    buildEmptyImage(imagePath);
    const sb = packViaPhp(imagePath, new TestRegistry([new TestRegistryEntry('', true)]));
  if (process.env.SKIP_PHP_PACK !== '1') {
      // optional: succeeds when php + bootstrap exist
      if (sb !== null) {
        expect(sb.rootPageOffset).toBeGreaterThan(0);
      }
    }
  });
});
