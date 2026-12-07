import { PageType } from './binary.js';

export interface ClustersBlock {
  dirSizesKib: number[];
  fileSizesKib: number[];
  dunBits: number;
  funBits: number;
  dirTypeBytes(): number;
  fileTypeBytes(): number;
  pageSizeBytes(pageType: PageType, clusterType: number): number;
  pickDirCluster(needContentBytes: number, headerBytes: number): number;
  pickFileCluster(payloadBytes: number, headerBytes: number): number;
  serialize(): string;
}

function typeBits(count: number): number {
  if (count <= 1) return 1;
  return Math.ceil(Math.log2(count));
}

function typeBytes(bits: number): number {
  return Math.ceil(bits / 8);
}

class ClustersBlockImpl implements ClustersBlock {
  readonly dunBits: number;
  readonly funBits: number;

  constructor(
    readonly dirSizesKib: number[],
    readonly fileSizesKib: number[],
  ) {
    this.dunBits = typeBits(dirSizesKib.length);
    this.funBits = typeBits(fileSizesKib.length);
  }

  dirTypeBytes(): number {
    return typeBytes(this.dunBits);
  }

  fileTypeBytes(): number {
    return typeBytes(this.funBits);
  }

  pageSizeBytes(pageType: PageType, clusterType: number): number {
    const sizes = pageType === PageType.Dir ? this.dirSizesKib : this.fileSizesKib;
    const kib = sizes[clusterType] ?? sizes[sizes.length - 1];
    return kib * 1024;
  }

  pickDirCluster(needContentBytes: number, headerBytes: number): number {
    return this.pickCluster(this.dirSizesKib, needContentBytes + headerBytes);
  }

  pickFileCluster(payloadBytes: number, headerBytes: number): number {
    return this.pickCluster(this.fileSizesKib, payloadBytes + headerBytes);
  }

  serialize(): string {
    const fmt = (sizes: number[]) => sizes.join('.');
    return `${fmt(this.dirSizesKib)};${fmt(this.fileSizesKib)}`;
  }

  private pickCluster(sizesKib: number[], needBytes: number): number {
    for (let index = 0; index < sizesKib.length; index++) {
      if (sizesKib[index] * 1024 >= needBytes) return index;
    }
    if (sizesKib.length === 0) throw new Error('empty cluster list');
    return sizesKib.length - 1;
  }
}

export function parseClustersBlock(raw: Buffer): ClustersBlock {
  const text = raw.toString('utf8');
  const [dirPart, filePart = ''] = text.split(';');
  const dirSizesKib = dirPart.split('.').filter(Boolean).map((x) => Number(x));
  const fileSizesKib = filePart.split('.').filter(Boolean).map((x) => Number(x));
  if (dirSizesKib.length === 0 || fileSizesKib.length === 0) {
    throw new Error('invalid ClustersBlock');
  }
  return new ClustersBlockImpl(dirSizesKib, fileSizesKib);
}

export function readClusterType(buf: Buffer, offset: number, bytes: number): number {
  let value = 0;
  for (let i = 0; i < bytes; i++) {
    value |= buf.readUInt8(offset + i) << (8 * i);
  }
  return value;
}
