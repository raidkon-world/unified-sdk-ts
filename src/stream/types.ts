export type Bytes = string | Uint8Array;

export interface StatInfo {
  getSize(): number;
}

export enum LockOperation {
  Shared = 'shared',
  Exclusive = 'exclusive',
  SharedNonBlocking = 'shared_non_blocking',
  ExclusiveNonBlocking = 'exclusive_non_blocking',
}

export enum CryptoMethod {
  TlsClient = 'tls_client',
  TlsServer = 'tls_server',
  TlsAnyClient = 'tls_any_client',
  TlsAnyServer = 'tls_any_server',
  TlsV12Client = 'tls_v1_2_client',
  TlsV12Server = 'tls_v1_2_server',
  TlsV13Client = 'tls_v1_3_client',
  TlsV13Server = 'tls_v1_3_server',
}

export interface StreamInterface {
  close(): void;
  isClosed(): boolean;
  getUri(): string | null;
  read(length: number): Bytes;
  write(data: Bytes): number;
  eof(): boolean;
  flush(): void;
  seek(offset: number, whence?: number): number;
  tell(): number;
  getStat(): StatInfo | null;
  isReadable(): boolean;
  isWritable(): boolean;
  isSeekable(): boolean;
  isBinary(): boolean;
  isTimedOut(): boolean;
  isBlocking(): boolean;
  getUnreadBytes(): number;
  isReadableForSelect(): boolean;
  isWritableForSelect(): boolean;
  isExceptForSelect(): boolean;
  setBlocking(blocking: boolean): void;
  setReadTimeout(seconds: number, microseconds?: number): void;
  setChunkSize(size: number): void;
  setReadBuffer(size: number): void;
  setWriteBuffer(size: number): void;
  getReadTimeoutSeconds(): number;
  getReadTimeoutMicroseconds(): number;
  getChunkSize(): number;
  getReadBuffer(): number;
  getWriteBuffer(): number;
  supportsLock(): boolean;
  lock(operation: LockOperation): boolean;
  unlock(): boolean;
  isTty(): boolean;
  isLocal(): boolean;
}

export interface CryptoMetaInterface {
  getProtocol(): string;
  getCipherName(): string;
  getCipherBits(): number;
  getCipherVersion(): string;
}

export interface SocketStreamInterface extends StreamInterface {
  getCryptoMeta(): CryptoMetaInterface | null;
  isCryptoEnabled(): boolean;
  enableCrypto(enable: boolean, method?: CryptoMethod): boolean;
}
