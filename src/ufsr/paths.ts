export function normInternal(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (normalized === '' || normalized === '.') return '';
  const parts: string[] = [];
  for (const segment of normalized.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.join('/');
}

export function dirname(internal: string): string {
  const norm = normInternal(internal);
  const idx = norm.lastIndexOf('/');
  return idx < 0 ? '' : norm.slice(0, idx);
}

export function basename(internal: string): string {
  const norm = normInternal(internal);
  const idx = norm.lastIndexOf('/');
  return idx < 0 ? norm : norm.slice(idx + 1);
}

export function joinInternal(parent: string, name: string): string {
  const p = normInternal(parent);
  const n = normInternal(name);
  if (p === '') return n;
  if (n === '') return p;
  return `${p}/${n}`;
}

export function depth(internal: string): number {
  const norm = normInternal(internal);
  return norm === '' ? 0 : norm.split('/').length;
}

export function toInternal(mountPath: string, canonicalPath: string): string | null {
  const mount = mountPath.replace(/\/$/, '');
  if (canonicalPath === mount) return '';
  const prefix = `${mount}/`;
  if (!canonicalPath.startsWith(prefix)) return null;
  return normInternal(canonicalPath.slice(prefix.length));
}

export function fromInternal(mountPath: string, internal: string): string {
  const mount = mountPath.replace(/\/$/, '');
  const norm = normInternal(internal);
  return norm === '' ? mount : `${mount}/${norm}`;
}
