import path from 'node:path';
import { Entity } from './entity.js';
import { IteratorOption, ReadOption, WriteOption } from './options.js';

export class PathInfo {
  constructor(private readonly value: Path) {}
  getPath(): Path { return this.value; }
  isAbsolute(): boolean { return path.isAbsolute(this.value.toString()); }
  getDirname(levels = 1): string | null {
    let p = this.value.toString();
    for (let i = 0; i < levels; i++) p = path.dirname(p);
    return p;
  }
  getBasename(): string | null { return path.basename(this.value.toString()); }
  getExtension(): string | null { return path.extname(this.value.toString()) || null; }
  getFilename(): string | null { return path.basename(this.value.toString(), this.getExtension() ?? undefined); }
  getScheme(): string | null { return this.value.toString().match(/^([a-zA-Z]+):\/\//)?.[1] ?? null; }
  getHost(): string | null {
    try { return new URL(this.value.toString()).host || null; } catch { return null; }
  }
  getPort(): number | null {
    try {
      const p = new URL(this.value.toString()).port;
      return p ? Number(p) : null;
    } catch { return null; }
  }
  getUser(): string | null { try { return new URL(this.value.toString()).username || null; } catch { return null; } }
  getPassword(): string | null { try { return new URL(this.value.toString()).password || null; } catch { return null; } }
}

export class Path {
  constructor(private value: string) {}
  static of(value: string): Path { return new Path(value); }
  static normalize(value: string): string { return path.normalize(value); }
  static absolute(value: string): string { return path.resolve(value); }
  toString(): string { return this.value; }
  getPath(): string { return this.value; }
  setPath(value: string): Path { this.value = value; return this; }
  toNormalize(): Path { this.value = Path.normalize(this.value); return this; }
  getNormalize(absolute = false): string { return absolute ? Path.absolute(Path.normalize(this.value)) : Path.normalize(this.value); }
  getInfo(): PathInfo { return new PathInfo(this); }
  dirname(levels = 1): Path { return Path.of(this.getInfo().getDirname(levels) ?? '/'); }
  entity(): Entity { return new Entity(this); }
  entities(option?: IteratorOption): Entity[] { return this.entity().children(option); }
  *iterator(option?: IteratorOption): Generator<Entity> { yield* this.entity().children(option); }
  getContent(option?: ReadOption): string | null { return this.entity().getContent(option); }
  putContent(data: string, option?: WriteOption): number | null { return this.entity().putContent(data, option); }
}
