import { StreamInterface } from '../stream/index.js';

export enum PathMode {
  Lazy,
  LoadFirstCall,
}

export enum PathType {
  File = 'file',
  Dir = 'dir',
  Link = 'link',
  Fifo = 'fifo',
  Char = 'char',
  Block = 'block',
  Socket = 'socket',
  Unknown = 'unknown',
}

export enum WriteMode {
  Replace,
  Append,
}

export enum WriteConflictPolicy {
  Overwrite,
  FailIfExists,
}

export enum CreateParentsPolicy {
  Skip,
  Create,
}

export enum AtomicWriteStrategy {
  None,
  TempAndRename,
}

export enum RegistryEntryType {
  File,
  Dir,
}

export interface ReadOption {
  useIncludePath?: boolean;
  context?: StreamInterface | null;
  offset?: number;
  length?: number | null;
}

export interface WriteOption {
  mode?: WriteMode;
  conflict?: WriteConflictPolicy;
  createParents?: CreateParentsPolicy;
  atomic?: AtomicWriteStrategy;
  lock?: boolean;
  context?: StreamInterface | null;
}

export interface OpenOption {
  useIncludePath?: boolean;
  context?: StreamInterface | null;
}

export interface DirOption {
  recursive?: boolean;
  mode?: number;
}

export interface HashOption {
  offset?: number;
  length?: number;
}

export interface IteratorOption {
  skipDotDirs?: boolean;
  recursive?: boolean;
}
