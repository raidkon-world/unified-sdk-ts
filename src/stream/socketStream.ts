import net from 'node:net';
import tls from 'node:tls';
import { NodeStream } from './nodeStream.js';
import { CryptoMethod, CryptoMetaInterface, SocketStreamInterface } from './types.js';

class TlsCryptoMeta implements CryptoMetaInterface {
  constructor(private readonly socket: tls.TLSSocket) {}

  getProtocol(): string { return this.socket.getProtocol() ?? ''; }
  getCipherName(): string { return this.socket.getCipher()?.name ?? ''; }
  getCipherBits(): number {
    const cipher = this.socket.getCipher();
    return cipher && 'bits' in cipher ? Number((cipher as { bits?: number }).bits ?? 0) : 0;
  }
  getCipherVersion(): string { return this.socket.getCipher()?.version ?? ''; }
}

export class SocketStream extends NodeStream implements SocketStreamInterface {
  private cryptoEnabled = false;
  private cryptoMeta: CryptoMetaInterface | null = null;
  private activeSocket: net.Socket | tls.TLSSocket;

  constructor(socket: net.Socket, uri?: string | null) {
    super({ readable: socket, writable: socket, uri: uri ?? null });
    this.activeSocket = socket;
  }

  static connect(path: string): Promise<SocketStream> {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      socket.connect(path, () => resolve(new SocketStream(socket, path)));
      socket.once('error', reject);
    });
  }

  getSocket(): net.Socket | tls.TLSSocket {
    return this.activeSocket;
  }

  getCryptoMeta(): CryptoMetaInterface | null {
    return this.cryptoMeta;
  }

  isCryptoEnabled(): boolean {
    return this.cryptoEnabled;
  }

  enableCrypto(enable: boolean, _method = CryptoMethod.TlsClient): boolean {
    if (!enable) {
      this.cryptoEnabled = false;
      this.cryptoMeta = null;
      return true;
    }
    if (this.cryptoEnabled) return true;
    if (!(this.activeSocket instanceof net.Socket) || this.activeSocket instanceof tls.TLSSocket) {
      return false;
    }
    try {
      const tlsSocket = tls.connect({
        socket: this.activeSocket,
        rejectUnauthorized: false,
      });
      this.activeSocket = tlsSocket;
      this.cryptoEnabled = true;
      this.cryptoMeta = new TlsCryptoMeta(tlsSocket);
      return true;
    } catch {
      return false;
    }
  }
}
