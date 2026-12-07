import { Fs } from './backend.js';
import { AliasRegistry, FsRegistry } from './registry.js';

export interface DispatchedPath {
  fs: Fs;
  path: string;
  streamPath: string;
  presentPath: string;
}

function findFsPrefix(streamPath: string): string | null {
  let selected: { prefix: string; length: number } | null = null;
  for (const prefix of FsRegistry.list()) {
    if (streamPath === prefix || streamPath.startsWith(`${prefix}/`)) {
      if (!selected || prefix.length > selected.length) {
        selected = { prefix, length: prefix.length };
      }
    }
  }
  return selected?.prefix ?? null;
}

function findAliasMount(presentPath: string): string | null {
  const keys = AliasRegistry.list().sort((a, b) => b.length - a.length);
  for (const mount of keys) {
    if (presentPath === mount || presentPath.startsWith(`${mount}/`)) {
      return mount;
    }
  }
  return null;
}

export function dispatchPath(presentPath: string): DispatchedPath {
  const streamPath = AliasRegistry.resolve(presentPath);
  const fs = FsRegistry.resolve({ toString: () => streamPath });
  const root = fs.getRootDir();

  if (fs.isOwn(presentPath)) {
    return { fs, path: presentPath, streamPath, presentPath };
  }

  const mount = findAliasMount(presentPath);
  if (mount && fs.isOwn(mount)) {
    return { fs, path: presentPath, streamPath, presentPath };
  }

  const prefix = findFsPrefix(streamPath);
  if (prefix) {
    const suffix = streamPath.slice(prefix.length);
    const normalized = suffix.startsWith('/') ? suffix : `/${suffix}`;
    if (root !== '/' && !root.startsWith('vfs:')) {
      const backendPath = `${root}${normalized}`.replace(/\/+/g, '/');
      return { fs, path: backendPath, streamPath, presentPath };
    }
    return { fs, path: streamPath, streamPath, presentPath };
  }

  return { fs, path: presentPath, streamPath, presentPath };
}

export function unresolvePath(streamPath: string): string {
  const mounts = AliasRegistry.list().sort((a, b) => b.length - a.length);
  for (const mount of mounts) {
    const dest = AliasRegistry.resolve(`${mount}/`);
    const destRoot = dest.endsWith('/') ? dest.slice(0, -1) : dest;
    if (streamPath === destRoot || streamPath.startsWith(`${destRoot}/`)) {
      const suffix = streamPath.slice(destRoot.length);
      return `${mount}${suffix}`;
    }
  }
  return streamPath;
}
