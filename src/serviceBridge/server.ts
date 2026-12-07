import net from 'node:net';
import { TransportPromise, sleep, toNativePromise } from '../async/index.js';
import { PromiseInterface } from '../async/types.js';
import { SocketStream } from '../stream/index.js';
import { ServerOption } from './options.js';
import { Data, FramedConn, Op } from './protocol.js';
import { CallRejectedError, ProtocolError, SocketError } from './exceptions.js';

interface RoutedPeer {
  id: string;
  conn: FramedConn;
  active: Map<number, AbortController>;
  owner: Server;
  extracted: boolean;
}

export interface EventNewConnection {
  readonly type: 'newConnection';
  connId: string;
  isAllowExtract(): boolean;
  extractToServer(): Server;
}

export interface EventNewMessage {
  readonly type: 'newMessage';
  data(): Data;
  isAllowExtract(): boolean;
  extractToServer(): Server;
}

export interface EventNewCall {
  readonly type: 'newCall';
  data(): Data;
  isAllowExtract(): boolean;
  extractToServer(): Server;
  isCanceled(): boolean;
  resolve(result: unknown): void;
  reject(error: CallRejectedError): void;
}

export type Event = EventNewConnection | EventNewMessage | EventNewCall;

export class Server {
  private server?: net.Server;
  private connSeq = 0;
  private readonly callbacks: Array<(event: Event) => void> = [];
  private readonly peers = new Set<RoutedPeer>();
  private closed = false;
  private listening = false;

  constructor(private readonly opt: ServerOption, private readonly internal = false) {
    if (!opt.socket && !opt.stream && !internal) {
      throw new SocketError('Either socket or stream option is required');
    }
  }

  onEvent(callback: (event: Event) => void): void {
    this.callbacks.push(callback);
  }

  private emit(event: Event): void {
    for (const callback of this.callbacks) callback(event);
  }

  private async listen(): Promise<void> {
    if (this.listening || this.opt.stream) return;
    await new Promise<void>((resolve, reject) => {
      this.server = net.createServer((socket) => void this.servePeer(socket));
      this.server.once('error', reject);
      this.server.listen(this.opt.socket!, () => resolve());
    });
    this.listening = true;
  }

  loop(ms = 0): PromiseInterface<void> {
    const out = new TransportPromise<void>();
    void (async () => {
      try {
        if (this.opt.stream) {
          await this.serveExternalStream(this.opt.stream);
        } else {
          await this.listen();
        }
        if (ms > 0) {
          await toNativePromise(sleep(ms));
          out.fulfill();
          return;
        }
        while (!this.closed) {
          await toNativePromise(sleep(20));
        }
        out.fulfill();
      } catch (e) {
        out.reject(e instanceof Error ? e : new Error(String(e)));
      }
    })();
    return out;
  }

  close(): void {
    this.closed = true;
    this.server?.close();
    this.peers.clear();
  }

  private async serveExternalStream(stream: import('../stream/index.js').StreamInterface): Promise<void> {
    const conn = new FramedConn(stream);
    await this.acceptPeer(conn);
    void this.serveAcceptedPeer(conn, `c${this.connSeq}`);
  }

  private async servePeer(socket: net.Socket): Promise<void> {
    const conn = new FramedConn(new SocketStream(socket));
    const id = await this.acceptPeer(conn);
    void this.serveAcceptedPeer(conn, id);
  }

  private async acceptPeer(conn: FramedConn): Promise<string> {
    const hello = await conn.readEnvelope();
    if (hello.op !== Op.ConnHello) throw new ProtocolError(`expected ${Op.ConnHello}`);
    const id = `c${++this.connSeq}`;
    await conn.writeEnvelope(Op.ConnHelloAck, id, 0, { conn_id: id });
    return id;
  }

  private serveAcceptedPeer(conn: FramedConn, id: string): void {
    const active = new Map<number, AbortController>();
    const peer: RoutedPeer = { id, conn, active, owner: this, extracted: false };
    this.peers.add(peer);
    this.emit({
      type: 'newConnection',
      connId: id,
      isAllowExtract: () => !peer.extracted,
      extractToServer: () => this.extractPeer(peer),
    });

    const loop = async () => {
      try {
        for (;;) {
          const env = await conn.readEnvelope();
          switch (env.op) {
            case Op.MessageSend:
              await conn.writeEnvelope(Op.MessageSendAck, id, env.req, {});
              peer.owner.emit({
                type: 'newMessage',
                data: () => env.body,
                isAllowExtract: () => !peer.extracted,
                extractToServer: () => this.extractPeer(peer),
              });
              break;
            case Op.CallInvoke: {
              const ac = new AbortController();
              active.set(env.req, ac);
              peer.owner.emit({
                type: 'newCall',
                data: () => env.body,
                isAllowExtract: () => !peer.extracted,
                extractToServer: () => this.extractPeer(peer),
                isCanceled: () => ac.signal.aborted,
                resolve: (result: unknown) => {
                  active.delete(env.req);
                  void conn.writeEnvelope(Op.CallResolve, id, env.req, (result ?? {}) as Data);
                },
                reject: (error: CallRejectedError) => {
                  active.delete(env.req);
                  void conn.writeEnvelope(Op.CallReject, id, env.req, {
                    code: error.code ?? 'error',
                    message: error.message,
                    meta: error.meta,
                  });
                },
              });
              break;
            }
            case Op.CallCancel: {
              const ac = active.get(env.req);
              ac?.abort();
              active.delete(env.req);
              break;
            }
            case Op.Ping:
              await conn.writeEnvelope(Op.Pong, id, env.req, {});
              break;
          }
        }
      } catch {
        // Connection may close asynchronously; peer cleanup happens in finally.
      } finally {
        this.peers.delete(peer);
      }
    };
    void loop();
  }

  private extractPeer(peer: RoutedPeer): Server {
    if (peer.extracted) return peer.owner;
    const dedicated = new Server({}, true);
    peer.owner = dedicated;
    peer.extracted = true;
    dedicated.peers.add(peer);
    return dedicated;
  }

  async *events(): AsyncGenerator<Event> {
    const queue: Event[] = [];
    const callback = (event: Event) => queue.push(event);
    this.onEvent(callback);
    while (!this.closed) {
      if (queue.length > 0) {
        yield queue.shift() as Event;
      } else {
        await toNativePromise(sleep(10));
      }
    }
  }
}
