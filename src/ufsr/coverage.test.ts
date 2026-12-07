import { describe, expect, it } from 'vitest';
import { AliasRegistry, FsRegistry } from '../fs/registry.js';
import { dispatchPath, unresolvePath } from '../fs/dispatch.js';
import { NativeFs } from '../fs/backend.js';
import { UfsrFs, buildExampleImageAsync, initPathHash } from './index.js';
import { BufferImage } from './image.js';
import { writeU64 } from './binary.js';

describe('ufsr and dispatch coverage gaps', () => {
  it('covers dispatch branches for mount-owned and vfs paths', async () => {
    const image = await buildExampleImageAsync();
    const mount = '/container/app';
    const ufsr = UfsrFs.fromBuffer(image, mount, false);
    AliasRegistry.clear();
    FsRegistry.clear();
    AliasRegistry.register(mount, 'vfs:///bundle');
    FsRegistry.register('vfs:///bundle', ufsr);

    expect(dispatchPath(`${mount}/hello.txt`).path).toBe(`${mount}/hello.txt`);
    expect(unresolvePath('vfs:///bundle/hello.txt')).toBe(`${mount}/hello.txt`);

    const native = new NativeFs('/native');
    FsRegistry.register('vfs:///native', native);
    const vfs = dispatchPath('vfs:///native/sub/file.txt');
    expect(vfs.fs).toBe(native);

    AliasRegistry.clear();
    FsRegistry.clear();
  });

  it('covers ufsr miss paths and open modes', async () => {
    await initPathHash();
    const image = await buildExampleImageAsync();
    const mount = '/m';
    const ufsr = UfsrFs.fromBuffer(image, mount, true);

    expect(ufsr.getContent(`${mount}/missing`)).toBeNull();
    expect(ufsr.getInfo(`${mount}/missing`).exists()).toBe(false);
    expect(ufsr.entities(`${mount}/missing`)).toEqual([]);
    expect(ufsr.entities('/other')).toEqual([]);
    expect(ufsr.open(`${mount}/missing`, 'r')).toBeNull();
    expect(ufsr.open(`${mount}/hello.txt`, 'w')).not.toBeNull();
    expect(ufsr.putContent(`${mount}/hello.txt`, 'x')).toBe(1);
    expect(ufsr.getContent(`${mount}/hello.txt`)).toBe('x');
    expect(ufsr.hash(`${mount}/missing`, 'sha1')).toBeNull();
    expect(ufsr.setChmod(`${mount}/hello.txt`, 0o644)).toBe(true);
    expect(ufsr.touch(`${mount}/hello.txt`)).toBe(true);
    expect(ufsr.unlink(`${mount}/hello.txt`)).toBe(true);
    expect(ufsr.mkdir(`${mount}/d`)).toBe(true);
    expect(ufsr.symlinkTo(`${mount}/ln`, 't')).toBe(true);
    expect(ufsr.getInfo('/absent').exists()).toBe(false);
  });

  it('resolveEntry falls back to tree when index page is cleared', async () => {
    await initPathHash();
    const image = await buildExampleImageAsync();
    const bad = Buffer.from(image);
    writeU64(bad, 16, 0);
    const ufsr2 = UfsrFs.fromBuffer(bad, '/m', false);
    expect(ufsr2.getContent('/m/hello.txt')).toBe('Hi\n');
  });

  it('reads image file via BufferImage helpers', async () => {
    const image = await buildExampleImageAsync();
    const bufImage = BufferImage.fromBuffer(image, '/tmp/x.ufsr');
    expect(bufImage.path()).toBe('/tmp/x.ufsr');
    expect(bufImage.size()).toBe(image.length);
    expect(bufImage.read(0, 4)).toBe('UFSR');
    bufImage.write(0, 'UFSR');
    expect(bufImage.refreshSize()).toBe(image.length);
    bufImage.truncate(100);
    expect(bufImage.size()).toBe(100);
    expect(bufImage.flock(1)).toBe(true);
  });
});
