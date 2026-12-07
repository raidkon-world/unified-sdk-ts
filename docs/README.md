# TypeScript SDK — `@raidkon/unified`

Пакет: `module-data-bridge/ext/raidkon-unified/sdk/ts`.

## Установка

```bash
cd sdk/ts
npm install
npm run build
npm test -- --coverage
```

## Публичные entry points

| Импорт | Содержимое |
|--------|------------|
| `@raidkon/unified` | serviceBridge, async, re-exports namespaces |
| `@raidkon/unified/serviceBridge` | `Client`, `Server`, wire v2 |
| `@raidkon/unified/async` | `TransportPromise`, `timeout`, combinators |
| `@raidkon/unified/stream` | `StreamInterface`, `SocketStream`, `ProxyStream` |
| `@raidkon/unified/fs` | `Path`, `Entity`, `Finder`, registries, `dispatchPath` |
| `@raidkon/unified/ufsr` | `UfsrFs`, wire 0.0.1 read, fixtures |
| `@raidkon/unified/exec` | `Execute`, `ExecuteRegistry`, `ChainExecuteRegistry` |

## Быстрый старт

### Service Bridge

```typescript
import { Client, Server } from '@raidkon/unified/serviceBridge';

const server = new Server({ socket: '/tmp/bridge.sock' });
server.onEvent((ev) => { /* newConnection | newMessage | newCall */ });
await server.loop(0);

const client = await Client.connect({ socket: '/tmp/bridge.sock' });
await client.send({ ping: true }).toPromise();
```

### FS + UFSR mount

```typescript
import { AliasRegistry, FsRegistry, Path } from '@raidkon/unified/fs';
import { UfsrFs } from '@raidkon/unified/ufsr';

const mount = '/app';
const ufsr = UfsrFs.fromFile('/data/app.ufsr', mount, false);
AliasRegistry.register(mount, 'vfs:///app.bundle');
FsRegistry.register('vfs:///app.bundle', ufsr);

const content = Path.of('/app/hello.txt').getContent();
```

### Exec

```typescript
import { Execute, ExecuteSpecCompiler } from '@raidkon/unified/exec';

const response = Execute.run(ExecuteSpecCompiler.fromString('echo ok'));
console.log(response.getStdout());
```

## Статус (2026-07-08)

| Раздел | Статус |
|--------|--------|
| Socket bridge | ✅ |
| Async | ✅ |
| Stream + SocketStream | ✅ read path; TLS hook API |
| FS dispatch | ✅ `dispatchPath` / registries |
| UFSR wire 0.0.1 read | ✅ superblock, clusters, index, pages, directory; PHP cross-read |
| UFSR write / packer | ✅ putContent, freelist, sidecar locks, ImageMutator, ImagePacker / `initRegistryFiles` |
| Exec + registry hooks | ✅ |

Остаток: нет.

## Тесты

- Unit: `src/**/*.test.ts`
- UFSR fixture: hex/layout из [docs/ufsr/example.md](../../../docs/ufsr/example.md)
- PHP cross-read: `php-crypt/tests/glob/stub-ufsr/app.ufsr` (`RAIDKON_UFSR_FIXTURE`, `SKIP_UFSR_FIXTURE=1`)
- Cross: alias → FsRegistry → UfsrFs в `src/ufsr/ufsr.test.ts`

Команда: `npm test -- --coverage`
