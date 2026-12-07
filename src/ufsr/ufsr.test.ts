import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { AliasRegistry, FsRegistry } from '../fs/index.js';
import { Path } from '../fs/path.js';
import { dispatchPath } from '../fs/dispatch.js';
import { Execute, ExecuteMode, ExecuteSpecCompiler } from '../exec/index.js';
import {
  buildExampleImageAsync,
  EXAMPLE_OFFSETS,
  initPathHash,
  parseSuperblock,
  UfsrFs,
} from './index.js';

describe('ufsr module', () => {
  beforeAll(async () => {
    await initPathHash();
  });

  it('parses superblock hex from example.md', async () => {
    const image = await buildExampleImageAsync();
    const superblock = parseSuperblock(image);
    expect(superblock.rootPageOffset).toBe(EXAMPLE_OFFSETS.root);
    expect(superblock.indexPageOffset).toBe(EXAMPLE_OFFSETS.indexPage);
    expect(superblock.clustersLength).toBe(7);
    expect(superblock.size).toBe(EXAMPLE_OFFSETS.size);
    expect(image.subarray(56, 63).toString('utf8')).toBe('1.4;2.4');
  });

  it('reads hello.txt via wire 0.0.1 index and tree', async () => {
    const image = await buildExampleImageAsync();
    const mount = '/mount';
    const ufsr = UfsrFs.fromBuffer(image, mount, false);
    const helloPath = `${mount}/hello.txt`;

    expect(ufsr.getImagePath()).toBe('');
    expect(ufsr.getRootDir()).toBe(mount);
    expect(ufsr.isOwn(helloPath)).toBe(true);
    expect(ufsr.isOwn('/other')).toBe(false);
    expect(ufsr.getContent(helloPath)).toBe('Hi\n');
    expect(ufsr.getInfo(helloPath).isFile()).toBe(true);
    expect(ufsr.getInfo(helloPath).getSize()).toBe(3);
    expect(ufsr.hash(helloPath, 'sha256')).toHaveLength(64);
    expect(ufsr.entities(mount).map((p) => p.replace(`${mount}/`, ''))).toContain('hello.txt');

    const stream = ufsr.open(helloPath, 'r');
    expect(stream).not.toBeNull();
    expect(Buffer.from(stream!.read(10) as Buffer).toString()).toBe('Hi\n');
    stream?.close();
  });

  it('maps paths and read-only/read-write behavior', async () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ufsr-sdk-'));
    const imagePath = path.join(baseDir, 'example.ufsr');
    fs.writeFileSync(imagePath, await buildExampleImageAsync());

    const mount = '/mount';
    const ro = UfsrFs.fromFile(imagePath, mount, false);
    expect(ro.getImagePath()).toBe(imagePath);
    expect(ro.putContent(`${mount}/hello.txt`, 'x')).toBeNull();
    expect(ro.setChmod(`${mount}/hello.txt`, 0o644)).toBeNull();
    expect(ro.setChown(`${mount}/hello.txt`, 1)).toBeNull();
    expect(ro.setChgrp(`${mount}/hello.txt`, 1)).toBeNull();
    expect(ro.touch(`${mount}/hello.txt`)).toBeNull();
    expect(ro.unlink(`${mount}/hello.txt`)).toBeNull();
    expect(ro.mkdir(`${mount}/dir`)).toBeNull();
    expect(ro.rmdir(`${mount}/dir`)).toBeNull();
    expect(ro.renameTo(`${mount}/hello.txt`, `${mount}/x`)).toBeNull();
    expect(ro.copyTo(`${mount}/hello.txt`, `${mount}/x`)).toBeNull();
    expect(ro.symlinkTo(`${mount}/ln`, 'x')).toBeNull();
    expect(ro.linkTo(`${mount}/hello.txt`, `${mount}/lnk`)).toBe(false);
    expect(ro.realpath(`${mount}/hello.txt`)).toBe(`${mount}/hello.txt`);
    expect(ro.isUpload('/x')).toBe(false);
    expect(ro.moveUpload('/a', '/b')).toBe(false);
    expect(ro.diskFreeSpace()).toBeGreaterThanOrEqual(0);
    expect(ro.diskTotalSpace()).toBe(EXAMPLE_OFFSETS.size);
    expect(ro.isBuffering()).toBe(false);
    ro.startBuffering();
    ro.stopBuffering();
    expect(() => ro.initRegistryFiles({})).toThrowError('UfsrFs is read-only');

    const rw = UfsrFs.fromFile(imagePath, mount, true);
    expect(rw.setChown(`${mount}/hello.txt`, 'name')).toBe(false);
    expect(rw.setChgrp(`${mount}/hello.txt`, 'name')).toBe(false);
    rw.clearCache();
    rw.initRegistryFiles({ all: () => [{ getPath: () => '', isDir: () => true, getMode: () => 0o755, getUid: () => 0, getGid: () => 0, getSizeBytes: () => 0 }] });
    expect(rw.putContent(`${mount}/new.txt`, 'ok')).toBe(2);
    expect(rw.getContent(`${mount}/new.txt`)).toBe('ok');
  });
});

describe('cross-module integration', () => {
  beforeAll(async () => {
    await initPathHash();
  });

  it('dispatches ufsr mount through alias and fs registries', async () => {
    const image = await buildExampleImageAsync();
    const mount = '/app';
    const ufsr = UfsrFs.fromBuffer(image, mount, false);
    AliasRegistry.clear();
    FsRegistry.clear();
    AliasRegistry.register('/app', 'vfs:///bundle');
    FsRegistry.register('vfs:///bundle', ufsr);

    const dispatched = dispatchPath('/app/hello.txt');
    expect(dispatched.fs).toBe(ufsr);
    expect(dispatched.path).toBe('/app/hello.txt');
    expect(dispatched.fs.getContent(dispatched.path)).toBe('Hi\n');

    const entity = Path.of('/app/hello.txt').entity();
    expect(entity.getContent()).toBe('Hi\n');
    expect(entity.getInfo().isFile()).toBe(true);

    AliasRegistry.clear();
    FsRegistry.clear();
  });

  it('exec pipes work with stream-backed process control', async () => {
    const response = Execute.run(
      ExecuteSpecCompiler.fromArgv(['node', '-e', 'process.stdout.write("pipe-ok")']),
      { mode: ExecuteMode.Direct, captureStdout: true, controlExecute: true, wait: true },
    );
    expect(response.getStdout()).toContain('pipe-ok');
    response.getProcess()?.kill();
    response.getProcess()?.close();
  });
});
