import { Fs, NativeFs } from './backend.js';

class AliasRegistryImpl {
  private readonly map = new Map<string, string>();

  register(mount: string, dest: string | string[], replace = true, defaultDest: string | null = null): void {
    if (!replace && this.map.has(mount)) return;
    const value = Array.isArray(dest) ? (defaultDest ?? dest[0] ?? '') : dest;
    this.map.set(normalizePrefix(mount), value);
  }

  unregister(mount: string): void { this.map.delete(normalizePrefix(mount)); }
  clear(): void { this.map.clear(); }
  has(mount: string): boolean { return this.map.has(normalizePrefix(mount)); }
  list(): string[] { return [...this.map.keys()]; }

  resolve(value: string): string {
    const keys = [...this.map.keys()].sort((a, b) => b.length - a.length);
    for (const key of keys) {
      if (value === key || value.startsWith(`${key}/`)) {
        return value.replace(key, this.map.get(key)!);
      }
    }
    return value;
  }
}

class FsRegistryImpl {
  private readonly map = new Map<string, { handler: Fs; priority: number }>();
  private nativeFs = new NativeFs('/');

  register(pathPrefix: string, handler: Fs, priority = 0): void {
    this.map.set(normalizePrefix(pathPrefix), { handler, priority });
  }
  unregister(handler: Fs): void {
    for (const [prefix, v] of this.map) if (v.handler === handler) this.map.delete(prefix);
  }
  unregisterByPrefix(pathPrefix: string): void { this.map.delete(normalizePrefix(pathPrefix)); }
  clear(): void { this.map.clear(); }
  has(pathPrefix: string): boolean { return this.map.has(normalizePrefix(pathPrefix)); }
  list(): string[] { return [...this.map.keys()]; }
  get(pathPrefix: string): Fs | null { return this.map.get(normalizePrefix(pathPrefix))?.handler ?? null; }
  native(): Fs { return this.nativeFs; }

  resolve(pathValue: { toString(): string }): Fs {
    const pathText = pathValue.toString();
    let selected: { handler: Fs; priority: number; prefix: string } | null = null;
    for (const [prefix, value] of this.map) {
      if (pathText.startsWith(prefix)) {
        if (!selected || prefix.length > selected.prefix.length || value.priority > selected.priority) {
          selected = { ...value, prefix };
        }
      }
    }
    return selected?.handler ?? this.nativeFs;
  }
}

function normalizePrefix(prefix: string): string {
  return prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
}

export const AliasRegistry = new AliasRegistryImpl();
export const FsRegistry = new FsRegistryImpl();
