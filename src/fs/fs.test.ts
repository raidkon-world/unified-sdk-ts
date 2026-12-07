import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { NativeFs, ensureDir } from './backend.js';
import { Entity } from './entity.js';
import {
  AliasRegistry,
  FsRegistry,
} from './registry.js';
import { dispatchPath } from './dispatch.js';
import { Finder, FinderOption } from './finder.js';
import { Path, PathInfo } from './path.js';
import {
  AtomicWriteStrategy,
  CreateParentsPolicy,
  PathMode,
  PathType,
  RegistryEntryType,
  WriteConflictPolicy,
  WriteMode,
} from './options.js';
import {
  FsError,
  NotFoundError,
  NotReadableError,
  NotWritableError,
  ReadError,
  WriteError,
  OpenError,
  AlreadyExistsError,
  HashError,
  OperationError,
  PermissionError,
  TypeError as FsTypeError,
  SymlinkError,
  StatError,
} from './exceptions.js';
import * as fsIndex from './index.js';

describe('fs module', () => {
  it('exports fs surface', () => {
    expect(fsIndex.Path).toBe(Path);
    expect(fsIndex.Entity).toBe(Entity);
    expect(fsIndex.Finder).toBe(Finder);
    expect(fsIndex.AliasRegistry).toBe(AliasRegistry);
    expect(fsIndex.FsRegistry).toBe(FsRegistry);
    expect(fsIndex.NativeFs).toBe(NativeFs);
  });

  it('covers fs error hierarchy', () => {
    const errors = [
      new FsError('x'),
      new NotFoundError('x'),
      new NotReadableError('x'),
      new NotWritableError('x'),
      new ReadError('x'),
      new WriteError('x'),
      new OpenError('x'),
      new AlreadyExistsError('x'),
      new HashError('x'),
      new OperationError('x'),
      new PermissionError('x'),
      new FsTypeError('x'),
      new SymlinkError('x'),
      new StatError('x'),
    ];
    for (const e of errors) expect(e).toBeInstanceOf(FsError);
  });

  it('covers enums from options', () => {
    expect(PathMode.Lazy).toBe(0);
    expect(PathMode.LoadFirstCall).toBe(1);
    expect(PathType.File).toBe('file');
    expect(WriteMode.Replace).toBe(0);
    expect(WriteMode.Append).toBe(1);
    expect(WriteConflictPolicy.Overwrite).toBe(0);
    expect(CreateParentsPolicy.Create).toBe(1);
    expect(AtomicWriteStrategy.TempAndRename).toBe(1);
    expect(RegistryEntryType.File).toBe(0);
  });

  it('Path and PathInfo parse and delegate', () => {
    const p = Path.of('/tmp/demo/file.txt');
    const info = p.getInfo();
    expect(info).toBeInstanceOf(PathInfo);
    expect(info.getPath()).toBe(p);
    expect(info.isAbsolute()).toBe(true);
    expect(info.getDirname()).toBe('/tmp/demo');
    expect(info.getDirname(2)).toBe('/tmp');
    expect(info.getBasename()).toBe('file.txt');
    expect(info.getExtension()).toBe('.txt');
    expect(info.getFilename()).toBe('file');

    const u = Path.of('https://user:pass@example.com:8443/a');
    const ui = u.getInfo();
    expect(ui.getScheme()).toBe('https');
    expect(ui.getHost()).toBe('example.com:8443');
    expect(ui.getPort()).toBe(8443);
    expect(ui.getUser()).toBe('user');
    expect(ui.getPassword()).toBe('pass');

    const bad = Path.of('::bad::').getInfo();
    expect(bad.getHost()).toBeNull();
    expect(bad.getPort()).toBeNull();
    expect(bad.getUser()).toBeNull();
    expect(bad.getPassword()).toBeNull();

    expect(Path.normalize('/tmp/../tmp/x')).toBe(path.normalize('/tmp/../tmp/x'));
    expect(Path.absolute('.')).toBe(path.resolve('.'));
    expect(p.getPath()).toBe('/tmp/demo/file.txt');
    expect(p.toString()).toBe('/tmp/demo/file.txt');
    p.setPath('/tmp/demo2/./x');
    expect(p.toNormalize().toString()).toBe(path.normalize('/tmp/demo2/./x'));
    expect(p.getNormalize(true)).toBe(path.resolve(path.normalize('/tmp/demo2/x')));
    expect(p.dirname(10).toString()).toBe('/');
  });

  it('NativeFs and Entity operate on filesystem', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-sdk-'));
    const native = new NativeFs(root);
    FsRegistry.clear();

    expect(native.getRootDir()).toBe(root);
    expect(native.isOwn('/a')).toBe(false);
    expect(native.isOwn(root)).toBe(true);
    native.clearCache('/a');

    expect(native.entities('/missing')).toEqual([]);
    expect(native.getContent('/missing')).toBeNull();
    expect(native.putContent('/x/1.txt', 'hello', { createParents: CreateParentsPolicy.Create })).toBe(5);
    expect(native.getContent('/x/1.txt')).toBe('hello');
    expect(native.getContent('/x/1.txt', { offset: 1, length: 2 })).toBe('el');
    expect(native.putContent('/x/1.txt', '!', { mode: WriteMode.Append })).toBe(1);
    expect(native.getContent('/x/1.txt')).toBe('hello!');
    expect(native.hash('/x/1.txt', 'sha1')).toBe(crypto.createHash('sha1').update('hello!').digest('hex'));
    expect(native.hash('/x/missing', 'sha1')).toBeNull();
    expect(native.setChown('/x/1.txt', 'user')).toBe(false);
    expect(native.setChgrp('/x/1.txt', 'group')).toBe(false);
    expect(native.touch('/x/1.txt')).toBe(true);
    expect(native.mkdir('/x/dir', { recursive: true })).toBe(true);
    expect(native.rmdir('/x/missing')).toBeNull();
    expect(native.copyTo('/x/1.txt', '/x/2.txt')).toBe(true);
    expect(native.renameTo('/x/2.txt', '/x/3.txt')).toBe(true);
    expect(native.realpath('/x/3.txt')).not.toBeNull();
    expect(native.diskFreeSpace('/')).toBeTypeOf('number');
    expect(native.diskTotalSpace('/')).toBeTypeOf('number');
    expect(native.isUpload('/x')).toBe(false);
    expect(native.moveUpload('/a', '/b')).toBe(false);
    expect(native.linkTo('/x/3.txt', '/x/4.txt')).toBe(true);
    expect(native.symlinkTo('/x/5-link', '/x/3.txt')).toBe(true);
    expect(native.unlink('/x/4.txt')).toBe(true);
    expect(native.unlink('/x/missing')).toBeNull();
    expect(native.setChmod('/x/3.txt', 0o644)).toBe(true);

    FsRegistry.clear();
    const entity = Path.of(path.join(root, 'x/1.txt')).entity();
    const info = entity.getInfo();
    expect(info.exists()).toBe(true);
    expect(info.isFile()).toBe(true);
    expect(info.isDir()).toBe(false);
    expect(info.isLink()).toBe(false);
    expect(info.isReadable()).toBe(true);
    expect(info.isWritable()).toBe(true);
    expect(info.isExecutable()).toBe(true);
    expect(info.getSize()).toBeGreaterThan(0);
    expect(info.getType()).toBe('file');
    expect(info.getMimeContentType()).toBeNull();
    expect(info.getModificationTime()).not.toBeNull();
    expect(info.getAccessTime()).not.toBeNull();
    expect(info.getMetadataChangeTime()).not.toBeNull();
    expect(info.getPerms()).not.toBeNull();
    expect(info.getOwner()).not.toBeNull();
    expect(info.getGroup()).not.toBeNull();
    expect(info.getInode()).not.toBeNull();
    expect(info.getStat()).not.toBeNull();
    expect(info.getLstat()).not.toBeNull();
    expect(info.getLinkTarget()).toBeNull();
    expect(info.getLinkInfo()).not.toBeNull();

    expect(entity.getContent()).toBe('hello!');
    expect(entity.putContent('world')).toBe(5);
    const openRead = entity.open('r');
    expect(openRead).not.toBeNull();
    openRead?.close();
    const openWrite = entity.open('w');
    expect(openWrite).not.toBeNull();
    openWrite?.close();
    expect(entity.exists()).toBe(true);
    expect(entity.isFile()).toBe(true);
    expect(entity.isDir()).toBe(false);
    expect(entity.isLink()).toBe(false);
    expect(entity.isReadable()).toBe(true);
    expect(entity.isWritable()).toBe(true);
    expect(entity.isExecutable()).toBe(true);
    expect(entity.hash('sha1')).not.toBeNull();
    expect(entity.setChmod(0o644)).toBe(true);
    expect(entity.setChown('bad')).toBe(false);
    expect(entity.setChgrp('bad')).toBe(false);
    expect(entity.touch()).toBe(true);

    const dirEntity = Path.of(path.join(root, 'x/child')).entity();
    expect(dirEntity.mkdir()).toBe(true);
    expect(dirEntity.rmdir()).toBe(true);

    const copyEntity = Path.of(path.join(root, 'x/copy.txt')).entity();
    expect(entity.copyTo(copyEntity)).toBe(true);
    const renameEntity = Path.of(path.join(root, 'x/renamed.txt')).entity();
    expect(copyEntity.renameTo(renameEntity)).toBe(true);
    const linkEntity = Path.of(path.join(root, 'x/linked.txt')).entity();
    expect(renameEntity.linkTo(linkEntity)).toBe(true);
    const symlinkEntity = Path.of(path.join(root, 'x/symlink.txt')).entity();
    expect(symlinkEntity.symlinkTo(path.join(root, 'x/renamed.txt'))).toBe(true);
    expect(symlinkEntity.realpath()).not.toBeNull();
    expect(linkEntity.unlink()).toBe(true);

    const dir = Path.of(path.join(root, 'x'));
    const children = dir.entities({ skipDotDirs: true });
    expect(children.length).toBeGreaterThan(0);
    const iterChildren = [...dir.iterator({ skipDotDirs: true })];
    expect(iterChildren.length).toBe(children.length);

    await ensureDir(path.join(root, 'nested', 'dir'));
    expect(fs.existsSync(path.join(root, 'nested', 'dir'))).toBe(true);
  });

  it('Finder filters, recursion and sorting', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-sdk-'));
    fs.mkdirSync(path.join(root, 'a'));
    fs.mkdirSync(path.join(root, '.dot'));
    fs.writeFileSync(path.join(root, 'a', 'x.txt'), 'x');
    fs.writeFileSync(path.join(root, 'a', 'y.log'), 'y');
    fs.writeFileSync(path.join(root, '.dot', 'hidden.txt'), 'h');

    const option = new FinderOption()
      .setRoot(Path.of(root))
      .setSkipDotDirs(true)
      .setReadMode(PathMode.LoadFirstCall)
      .setBase(Path.of(root))
      .setFilterCallback((e) => e.toString().endsWith('.txt'));
    option.onlyDirectories = false;
    option.sortResults = true;
    option.markDirectories = true;
    option.matchLiteralWhenNoWildcards = false;
    option.noBackslashEscape = true;
    option.stopOnReadError = true;
    option.expandBraces = false;
    expect(option.hasFilterCallback()).toBe(true);
    expect(option.getFilterCallback()).not.toBeNull();
    option.clearFilterCallback();
    expect(option.hasFilterCallback()).toBe(false);

    const finder = Finder.create().setPattern('**/*.txt').setOptions(
      option.setFilterCallback((e) => e.toString().endsWith('.txt')),
    );
    expect(finder.getPattern()).toBe('**/*.txt');
    expect(finder.getOptions()).toBe(option);
    const found = finder.entities();
    expect(found.map((x) => x.toString())).toEqual([path.join(root, 'a', 'x.txt')]);
    const iter = [...finder.iterator()];
    expect(iter.length).toBe(1);

    option.onlyDirectories = true;
    const dirs = finder.entities();
    expect(dirs).toEqual([]);
  });

  it('AliasRegistry and FsRegistry resolution rules', () => {
    AliasRegistry.clear();
    AliasRegistry.register('/app', 'vfs:///bundle');
    AliasRegistry.register('/app/deep', ['vfs:///d1', 'vfs:///d2'], true, 'vfs:///d2');
    expect(AliasRegistry.has('/app')).toBe(true);
    expect(AliasRegistry.list().length).toBe(2);
    expect(AliasRegistry.resolve('/app/deep/file.txt')).toBe('vfs:///d2/file.txt');
    AliasRegistry.unregister('/app/deep');
    expect(AliasRegistry.resolve('/app/file.txt')).toBe('vfs:///bundle/file.txt');
    AliasRegistry.register('/app', 'vfs:///new', false);
    expect(AliasRegistry.resolve('/app/file.txt')).toBe('vfs:///bundle/file.txt');
    AliasRegistry.clear();

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-sdk-'));
    const fs1 = new NativeFs(root);
    const fs2 = new NativeFs('/');
    FsRegistry.clear();
    FsRegistry.register('/a', fs1, 0);
    FsRegistry.register('/a/deeper', fs2, 1);
    expect(FsRegistry.has('/a')).toBe(true);
    expect(FsRegistry.list().length).toBe(2);
    expect(FsRegistry.get('/a')).toBe(fs1);
    expect(FsRegistry.resolve({ toString: () => '/a/deeper/file' })).toBe(fs2);
    expect(FsRegistry.resolve({ toString: () => '/z' })).toBe(FsRegistry.native());
    FsRegistry.unregisterByPrefix('/a/deeper');
    expect(FsRegistry.get('/a/deeper')).toBeNull();
    FsRegistry.unregister(fs1);
    expect(FsRegistry.has('/a')).toBe(false);
    FsRegistry.clear();
    expect(AliasRegistry.resolve('/unknown/path')).toBe('/unknown/path');
  });

  it('dispatch resolves native and vfs backends', () => {
    const native = new NativeFs('/tmp/native-root');
    FsRegistry.clear();
    FsRegistry.register('vfs:///bundle', native);
    const dispatched = dispatchPath('vfs:///bundle/file.txt');
    expect(dispatched.fs).toBe(native);
    expect(dispatched.path).toContain('file.txt');
    FsRegistry.clear();
  });

  it('covers NativeFs edge cases and EntityInfo branches', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-edge-'));
    const native = new NativeFs(root);
    fs.writeFileSync(path.join(root, 'base.txt'), 'data');

    const missing = native.getInfo('/missing');
    expect(missing.exists()).toBe(false);
    expect(missing.isFile()).toBe(false);
    expect(missing.isDir()).toBe(false);
    expect(missing.isLink()).toBe(false);
    expect(missing.getSize()).toBeNull();

    native.symlinkTo('/link.txt', path.join(root, 'base.txt'));
    const linkInfo = native.getInfo('/link.txt');
    expect(linkInfo.isLink()).toBe(true);
    expect(linkInfo.getSize()).not.toBeNull();

    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const gid = typeof process.getgid === 'function' ? process.getgid() : 0;
    expect(native.setChown('/base.txt', uid)).toBe(true);
    expect(native.setChgrp('/base.txt', gid)).toBe(true);

    fs.writeFileSync(path.join(root, 'not-a-dir'), 'x');
    expect(native.putContent('/not-a-dir/child.txt', 'fail')).toBeNull();
    const openSpy = vi.spyOn(fs, 'createReadStream').mockImplementation(() => {
      throw new Error('open failed');
    });
    expect(native.open('/blocked.txt', 'r')).toBeNull();
    openSpy.mockRestore();
    expect(native.touch('/missing-touch')).toBeNull();
    expect(native.mkdir('/not-a-dir/sub', { recursive: false })).toBeNull();

    const writeStream = native.open('/new-write.txt', 'w');
    expect(writeStream).not.toBeNull();
    writeStream?.close();

    fs.mkdirSync(path.join(root, 'with-dot'));
    fs.mkdirSync(path.join(root, 'with-dot', '.hidden'));
    fs.writeFileSync(path.join(root, 'with-dot', '.hidden', 'f.txt'), 'h');
    fs.writeFileSync(path.join(root, 'with-dot', 'visible.txt'), 'v');
    const dirEntity = Path.of(path.join(root, 'with-dot')).entity();
    const allChildren = dirEntity.children();
    expect(allChildren.some((e) => e.toString().includes('.hidden'))).toBe(true);
    const filtered = dirEntity.children({ skipDotDirs: true });
    expect(filtered.some((e) => e.toString().includes('.hidden'))).toBe(false);

    const symlinkEntity = Path.of(path.join(root, 'link.txt')).entity();
    expect(symlinkEntity.getInfo().getLinkTarget()).not.toBeNull();
    expect(symlinkEntity.getInfo().getType()).toBe('file');
  });
});
