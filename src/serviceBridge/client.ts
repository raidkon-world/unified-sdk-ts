import { CallPromise, TransportPromise } from '../async/promise.js';
import { CallPromiseInterface, PromiseInterface } from '../async/types.js';
import { SocketStream, StreamInterface } from '../stream/index.js';
import { ClientOption } from './options.js';
import { Data, FramedConn, Op } from './protocol.js';
import { CallRejectedError, ProtocolError, SocketError } from './exceptions.js';

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

export class Client {
  private conn!: FramedConn;
  private connId = '';
  private nextReq = 0;
  private readonly sendWait = new Map<number, TransportPromise<boolean>>();
  private readonly callWait = new Map<number, CallPromise<Data>>();
  private transport?: StreamInterface;
  private readonly connected: Promise<void>;
  private readerStarted = false;

  constructor(private readonly opt: ClientOption) {
    if (!opt.socket && !opt.stream) {
      throw new SocketError('Either socket or stream option is required');
    }
    this.connected = this.initialize();
  }

  private async initialize(): Promise<void> {
    if (this.opt.stream) {
      this.transport = this.opt.stream;
      this.conn = new FramedConn(this.transport);
    } else if (this.opt.socket) {
      this.transport = await SocketStream.connect(this.opt.socket);
      this.conn = new FramedConn(this.transport);
    } else {
      throw new SocketError('Either socket or stream option is required');
    }
    await this.handshake();
    this.startReader();
  }

  getStream(): StreamInterface {
    if (!this.transport) {
      throw new SocketError('client stream is not ready');
    }
    return this.transport;
  }

  private startReader(): void {
    if (this.readerStarted) return;
    this.readerStarted = true;
    const pump = async () => {
      try {
        for (;;) {
          const env = await this.conn.readEnvelope();
          this.dispatch(env);
        }
      } catch (e) {
        const err = asError(e);
        for (const pending of this.sendWait.values()) pending.reject(err);
        for (const pending of this.callWait.values()) pending.reject(err);
        this.sendWait.clear();
        this.callWait.clear();
      }
    };
    void pump();
  }

  private async handshake(): Promise<void> {
    await this.conn.writeEnvelope(Op.ConnHello, '', 0, { role: 'client' });
    const ack = await this.conn.readEnvelope();
    if (ack.op !== Op.ConnHelloAck) throw new ProtocolError(`expected ${Op.ConnHelloAck}`);
    this.connId = String(ack.body.conn_id ?? ack.conn);
  }

  private dispatch(env: { op: string; req: number; body: Data }): void {
    switch (env.op) {
      case Op.MessageSendAck: {
        const w = this.sendWait.get(env.req);
        this.sendWait.delete(env.req);
        w?.fulfill(true);
        break;
      }
      case Op.CallResolve: {
        const w = this.callWait.get(env.req);
        this.callWait.delete(env.req);
        w?.fulfill(env.body);
        break;
      }
      case Op.CallReject: {
        const w = this.callWait.get(env.req);
        this.callWait.delete(env.req);
        const code = String(env.body.code ?? 'error');
        const msg = String(env.body.message ?? 'rejected');
        w?.reject(new CallRejectedError(code, msg, env.body.meta as Data));
        break;
      }
      case Op.Ping:
        void this.conn.writeEnvelope(Op.Pong, this.connId, env.req, {});
        break;
    }
  }

  send(data: Data = {}): PromiseInterface<boolean> {
    const req = ++this.nextReq;
    const p = new TransportPromise<boolean>();
    this.sendWait.set(req, p);
    void this.connected
      .then(() => this.conn.writeEnvelope(Op.MessageSend, this.connId, req, data))
      .catch((e) => p.reject(asError(e)));
    return p;
  }

  call(data: Data = {}): CallPromiseInterface<unknown> {
    const req = ++this.nextReq;
    const p = new CallPromise<Data>();
    this.callWait.set(req, p);
    p.setCancel(() => {
      void this.conn.writeEnvelope(Op.CallCancel, this.connId, req, {});
    });
    void this.connected
      .then(() => this.conn.writeEnvelope(Op.CallInvoke, this.connId, req, data))
      .catch((e) => p.reject(asError(e)));
    return p;
  }

  close(): void {
    void this.connected.finally(() => {
      try {
        this.getStream().close();
      } catch {
        // no-op
      }
    });
  }

  static async connect(opt: ClientOption): Promise<Client> {
    const client = new Client(opt);
    await (client as unknown as { connected: Promise<void> }).connected;
    return client;
  }
}
