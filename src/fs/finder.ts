import { Path } from './path.js';
import { Entity } from './entity.js';
import { IteratorOption, PathMode } from './options.js';

export class FinderOption {
  markDirectories = false;
  sortResults = false;
  matchLiteralWhenNoWildcards = true;
  noBackslashEscape = false;
  onlyDirectories = false;
  stopOnReadError = false;
  expandBraces = true;
  root: Path | null = null;
  base: Path | null = null;
  readMode: PathMode = PathMode.Lazy;
  skipDotDirs = false;
  filterCallback: ((entity: Entity) => boolean) | null = null;

  setRoot(path: Path | null): FinderOption { this.root = path; return this; }
  setBase(path: Path | null): FinderOption { this.base = path; return this; }
  setReadMode(mode: PathMode): FinderOption { this.readMode = mode; return this; }
  setSkipDotDirs(skip = true): FinderOption { this.skipDotDirs = skip; return this; }
  setFilterCallback(fn: (entity: Entity) => boolean): FinderOption { this.filterCallback = fn; return this; }
  hasFilterCallback(): boolean { return this.filterCallback !== null; }
  clearFilterCallback(): FinderOption { this.filterCallback = null; return this; }
  getFilterCallback(): ((entity: Entity) => boolean) | null { return this.filterCallback; }
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '___DOUBLE_STAR___')
    .replace(/\*/g, '[^/]*')
    .replace(/___DOUBLE_STAR___/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

export class Finder {
  private pattern = '*';
  private options = new FinderOption();

  static create(): Finder { return new Finder(); }
  getPattern(): string { return this.pattern; }
  setPattern(pattern: string): Finder { this.pattern = pattern; return this; }
  getOptions(): FinderOption { return this.options; }
  setOptions(options: FinderOption): Finder { this.options = options; return this; }

  entities(): Entity[] {
    const root = this.options.root ?? Path.of('/');
    const iteratorOption: IteratorOption = { recursive: true, skipDotDirs: this.options.skipDotDirs };
    const rx = globToRegExp(this.pattern);
    const out: Entity[] = [];
    const walk = (entity: Entity) => {
      for (const child of entity.children(iteratorOption)) {
        const rel = child.toString().replace(`${root.toString().replace(/\/$/, '')}/`, '');
        if (rx.test(rel)) {
          if (!this.options.onlyDirectories || child.isDir()) {
            if (!this.options.filterCallback || this.options.filterCallback(child)) out.push(child);
          }
        }
        if (child.isDir()) walk(child);
      }
    };
    walk(root.entity());
    if (this.options.sortResults) out.sort((a, b) => a.toString().localeCompare(b.toString()));
    return out;
  }

  *iterator(): Generator<Entity> {
    yield* this.entities();
  }
}
