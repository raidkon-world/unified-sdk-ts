import { Data } from './protocol.js';

export class ServiceBridgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServiceBridgeError';
  }
}

export class SocketError extends ServiceBridgeError {
  constructor(message: string) {
    super(message);
    this.name = 'SocketError';
  }
}

export class ProtocolError extends ServiceBridgeError {
  constructor(message: string) {
    super(message);
    this.name = 'ProtocolError';
  }
}

export class CallRejectedError extends ServiceBridgeError {
  constructor(
    public readonly code: string | number,
    message: string,
    public readonly meta?: Data,
  ) {
    super(message);
    this.name = 'CallRejectedError';
  }
}
