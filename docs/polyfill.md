# Polyfill и адаптеры в TypeScript SDK

В PHP SDK «polyfill» — полноценная замена runtime (event loop, `Promise` на чистом PHP). В TypeScript среда **уже предоставляет** нативный `Promise`, `async/await`, таймеры libuv и модули Node (`node:fs`, `node:stream`, `node:child_process`).

Этот документ фиксирует **целевую архитектуру**: платформенный runtime Node.js + **адаптеры** к кросс-языковым контрактам [`../../../docs/`](../../../docs/README.md). Все шесть глобальных разделов обязательны в TS SDK — без исключений «backend-only».

Compat-слои (`deprecated`, `waitFor`) — не polyfill; к удалению см. [drop.md](drop.md).

---

## Принцип

```text
  Контракт (global docs)
           │
           ▼
  src/async/          ← TransportPromise, CallPromise (контракт)
  src/stream/         ← StreamInterface + Node-адаптеры
  src/fs/             ← Path, Entity, Fs + NativeFs (node:fs)
  src/ufsr/           ← UfsrFs (чистый TS, формат .ufsr)
  src/exec/           ← Process, Registry + node:child_process
           │
           ▼
  src/serviceBridge/  ← Client, Server; wire через StreamInterface
```

Отдельного PHP-style polyfill-каталога **не будет**: Node — платформенный runtime; `src/*` — реализации контракта и тонкие shim-слои.

---

## Async — interface контракта и реализация

Глобальный контракт [`async/promise.md`](../../../docs/async/promise.md): **`PromiseInterface` и `CallPromiseInterface` — interfaces**, не concrete class в `@raidkon/unified/async`.

| Слой | Роль в TS SDK |
|------|---------------|
| Контракт | `interface PromiseInterface<T>`, `interface CallPromiseInterface<T>` |
| **Реализация (polyfill)** | `TransportPromise<T>`, `CallPromise<T>` в `src/async/promise.ts` |
| `globalThis.Promise` | Платформенный runtime Node; **не** тип контракта |
| `timeout(promise, ms?)` | над контрактным `PromiseInterface` |
| `sleep(ms)` | таймер |

**Вывод:** публичный API — `TransportPromise` / `CallPromise` как реализация `PromiseInterface` / `CallPromiseInterface`.

### Чего не нужно polyfill'ить

| Контракт | PHP polyfill | TS |
|----------|:------------:|:--:|
| Event loop | ✅ `polyfill/async/EventLoop` | нативный libuv / Node |
| `await()` глобальная функция | ✅ | `async/await` языка |
| Комбинаторы `all`, `race`, … | ✅ (частично) | 📋 `src/async/combinators.ts` — обёртки над контрактным `PromiseInterface` или делегирование в нативный `Promise.all` после `timeout()` |

### Roadmap async (`src/async/`)

| Файл | Содержимое | Статус |
|------|------------|--------|
| `promise.ts` | ✅ `TransportPromise`, `CallPromise` (реализация `PromiseInterface` / `CallPromiseInterface`) | ✅ |
| `combinators.ts` | `all`, `allSettled`, `any`, `race` | 📋 |
| `exceptions.ts` | `AsyncError`, `TimeoutError`, `CallCancelledError` | 📋 |
| `interfaces.ts` *(план)* | экспорт типов `PromiseInterface`, `CallPromiseInterface` для потребителей | 📋 |

---

## Stream — адаптеры Node I/O

Контракт: [stream/stream-interface.md](../../../docs/stream/stream-interface.md).

| Контракт | Адаптер в TS SDK | Node API |
|----------|------------------|----------|
| `StreamInterface` | `stream/interface.ts` | абстракция |
| `SocketStream` | `stream/socketStream.ts` | `node:net.Socket`, unix path |
| Node Readable/Writable | `stream/nodeStream.ts` | `node:stream` |
| `ProxyStream` | `stream/proxy.ts` | tap для отладки |

**Service Bridge** не обходит stream-слой: `FramedConn` читает/пишет через `StreamInterface` ([transport.md](../../../docs/socket-bridge/transport.md)). Сегодня — прямой `net.Socket`; целевое состояние — `SocketStream` + `ClientOption.stream`.

**FS / Exec:** `Entity.open()` и stdio процесса возвращают тот же `StreamInterface`.

---

## FS — адаптер `node:fs`

Контракт: [fs/README.md](../../../docs/fs/README.md).

| Контракт | Реализация | Адаптер |
|----------|------------|---------|
| `Path`, `Entity`, `Finder` | `src/fs/*.ts` | чистый TS по global docs |
| `Fs` backend | `src/fs/backend/fs.ts` | интерфейс |
| `NativeFs` | `src/fs/backend/native.ts` | `node:fs`, `node:fs/promises`, `node:path` |
| `AliasRegistry`, `FsRegistry` | `src/fs/registry/` | in-memory + dispatch |
| `open()` → stream | `entity.ts` | делегирует в `stream/nodeStream.ts` |

Polyfill в смысле PHP **не нужен**: Node уже предоставляет ФС; задача SDK — canonical-пути, mount, реестры и единый `Entity` API.

---

## UFSR — чистый TypeScript (без нативного backend)

Контракт: [ufsr/README.md](../../../docs/ufsr/README.md).

Формат `.ufsr` — кросс-языковой бинарный контейнер. В TS **нет** готового системного аналога; реализация — **чистый TS** в `src/ufsr/`:

| Компонент | Файл | Примечание |
|-----------|------|------------|
| Index, clusters, freelist | `ufsr/index.ts`, `clusters.ts`, … | сверка с [`docs/ufsr/`](../../../docs/ufsr/README.md) и PHP `src/inc/fs/provider/ufsr/` |
| `UfsrFs` | `ufsr/ufsFs.ts` | backend для `fs.FsRegistry` |
| I/O страниц | `node:fs` file handle | только низкоуровневое чтение/запись файла-контейнера |

Это **не** polyfill, а полноценный порт формата; Node `fs` используется только как транспорт байтов файла `.ufsr`.

---

## Exec — адаптер `node:child_process`

Контракт: [exec/README.md](../../../docs/exec/README.md).

| Контракт | Реализация | Адаптер |
|----------|------------|---------|
| `Process` | `src/exec/process.ts` | spawn, wait, kill |
| `Registry` | `src/exec/registry.ts` | именованные команды |
| stdin/stdout/stderr | через `StreamInterface` | `stream/nodeStream.ts` ← `child_process` pipes |
| Backend | `src/exec/backend/node.ts` | `node:child_process.spawn` |

Зависимость: модуль `stream/` должен быть готов до Exec.

---

## Целевое состояние (end state)

```text
@raidkon/unified
├── serviceBridge/     Client, Server — контракт api.md
├── async/             TransportPromise, CallPromise, timeout, sleep, комбинаторы
├── stream/            StreamInterface + Node/socket адаптеры
├── fs/                Path, Entity, Finder, NativeFs, реестры
├── ufsr/              UfsrFs, формат .ufsr
└── exec/              Process, Registry, node child_process
```

| Элемент | Сейчас | End state |
|---------|--------|-----------|
| `TransportPromise` | реализация `PromiseInterface` | остаётся реализацией контракта |
| `stream` placeholder | пустой модуль | полная реализация |
| `fs`, `ufsr`, `exec` | отсутствуют | полные модули по [migrate.md](migrate.md) |
| PHP-style runtime polyfill | — | не применимо (Node = runtime) |

Compat-элементы (`deprecated`, `waitFor`, API вне spec) — [drop.md](drop.md).
