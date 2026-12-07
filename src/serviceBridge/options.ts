import { StreamInterface } from '../stream/index.js';

export interface ServerOption {
  socket?: string;
  stream?: StreamInterface;
}

export interface ClientOption {
  socket?: string;
  stream?: StreamInterface;
}
