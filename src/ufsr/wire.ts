export function packU8(value: number): Buffer {
  return Buffer.from([value & 0xff]);
}

export function packU16le(value: number): Buffer {
  const buf = Buffer.alloc(2);
  buf.writeUInt16LE(value, 0);
  return buf;
}

export function packU32le(value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(value, 0);
  return buf;
}

export function packU64le(value: bigint | number): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(value), 0);
  return buf;
}

export function packU(bits: number, value: number): Buffer {
  const nbytes = Math.ceil(bits / 8);
  const buf = Buffer.alloc(nbytes);
  for (let i = 0; i < nbytes; i++) {
    buf[i] = (value >> (8 * i)) & 0xff;
  }
  return buf;
}

export function concatBuffers(...parts: Buffer[]): Buffer {
  return Buffer.concat(parts);
}
