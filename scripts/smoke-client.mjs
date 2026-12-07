import net from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const msgpack = require('@msgpack/msgpack');

const sock = process.argv[2];
if (!sock) {
  console.error('usage: smoke-client.mjs <socket>');
  process.exit(1);
}

const FrameCtrl = 0x01;
const Op = {
  ConnHello: 'conn.hello',
  ConnHelloAck: 'conn.hello.ack',
  CallInvoke: 'call.invoke',
  CallResolve: 'call.resolve',
};

function writeFrame(type, body) {
  const hdr = Buffer.alloc(5);
  hdr[0] = type;
  hdr.writeUInt32LE(body.length, 1);
  return Buffer.concat([hdr, body]);
}

function packEnv(op, conn, req, body) {
  return msgpack.encode({ v: 2, op, conn, req, body: body ?? {} });
}

function readEnv(socket) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 5) return;
      const len = buf.readUInt32LE(1);
      if (buf.length < 5 + len) return;
      const body = buf.subarray(5, 5 + len);
      socket.off('data', onData);
      resolve(msgpack.decode(body));
    };
    socket.on('data', onData);
    socket.once('error', reject);
  });
}

async function main() {
  const socket = net.createConnection(sock);
  await new Promise((r, j) => {
    socket.once('connect', r);
    socket.once('error', j);
  });

  socket.write(writeFrame(FrameCtrl, packEnv(Op.ConnHello, '', 0, { role: 'client' })));
  const ack = await readEnv(socket);
  const connId = String(ack.body?.conn_id ?? ack.conn);

  socket.write(writeFrame(FrameCtrl, packEnv(Op.CallInvoke, connId, 1, { ping: 1 })));
  const res = await readEnv(socket);
  if (res.op !== Op.CallResolve || res.body?.lang !== 'ts') {
    console.error('bad response', res);
    process.exit(2);
  }
  process.stdout.write('ok\n');
  socket.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
