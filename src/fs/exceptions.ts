export class FsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FsError';
  }
}

export class NotFoundError extends FsError {}
export class NotReadableError extends FsError {}
export class NotWritableError extends FsError {}
export class ReadError extends FsError {}
export class WriteError extends FsError {}
export class OpenError extends FsError {}
export class AlreadyExistsError extends FsError {}
export class HashError extends FsError {}
export class OperationError extends FsError {}
export class PermissionError extends FsError {}
export class TypeError extends FsError {}
export class SymlinkError extends FsError {}
export class StatError extends FsError {}
