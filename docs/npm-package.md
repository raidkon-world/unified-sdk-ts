# npm-пакет `@raidkon/unified`

Языковые детали публикации TypeScript SDK. Имя пакета и структура `exports` согласованы с [глобальными namespace](../../../docs/README.md).

**Политика:** пакет покрывает **все** глобальные разделы — FS, UFSR, Socket bridge, Async, Stream, Exec. TypeScript SDK не ограничен socket-bridge; остальные subpath добавляются по roadmap [migrate.md](migrate.md).

> **Статус:** `package.json` и `tsconfig.json` в `ts/` **ещё не добавлены** в репозиторий. Ниже — целевая схема, выведенная из [`src/index.ts`](../src/index.ts), roadmap и артефактов `dist/`.

---

## Имя и расположение

| Поле | Значение |
|------|----------|
| npm name | `@raidkon/unified` |
| Каталог в монорепо | `module-data-bridge/ext/raidkon-unified/sdk/ts/` |
| Entry (publish) | `dist/` |
| Sources | `src/` |

---

## Модульная система: ESM only

Исходники используют **Node16/NodeNext**-стиль импортов с суффиксом `.js`:

```typescript
export * from './serviceBridge/index.js';
import { CallPromise } from '../async/promise.js';
```

| Параметр | Значение |
|----------|----------|
| `"type"` | `"module"` |
| Формат сборки | ESM (`.js` + `.d.ts`) |
| CJS / `require()` | не поддерживается |
| Минимальный runtime | Node.js 18+ (`node:net`, `node:fs`, `node:child_process`, native `Promise` — платформенный runtime, не контракт) |

---

## Целевой `package.json` → `exports`

```json
{
  "name": "@raidkon/unified",
  "version": "0.0.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    },
    "./serviceBridge": {
      "types": "./dist/serviceBridge/index.d.ts",
      "import": "./dist/serviceBridge/index.js"
    },
    "./async": {
      "types": "./dist/async/index.d.ts",
      "import": "./dist/async/index.js"
    },
    "./stream": {
      "types": "./dist/stream/index.d.ts",
      "import": "./dist/stream/index.js"
    },
    "./fs": {
      "types": "./dist/fs/index.d.ts",
      "import": "./dist/fs/index.js"
    },
    "./ufsr": {
      "types": "./dist/ufsr/index.d.ts",
      "import": "./dist/ufsr/index.js"
    },
    "./exec": {
      "types": "./dist/exec/index.d.ts",
      "import": "./dist/exec/index.js"
    },
    "./deprecated": {
      "types": "./dist/deprecated/index.d.ts",
      "import": "./dist/deprecated/index.js"
    }
  },
  "files": ["dist"],
  "engines": { "node": ">=18" },
  "dependencies": {
    "@msgpack/msgpack": "^3.0.0"
  },
  "devDependencies": {
    "typescript": "^5.0.0",
    "@types/node": "^20.0.0"
  },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "prepublishOnly": "npm run build"
  }
}
```

Subpath `./fs`, `./ufsr`, `./exec` публикуются **после** появления соответствующих каталогов в `src/` (до этого — не включать в `exports`, чтобы не ломать резолвинг).

### Соответствие namespace

| Import | Глобальный namespace | Каталог `src/` | Статус |
|--------|---------------------|----------------|--------|
| `@raidkon/unified` | корень | `index.ts` | re-export всех разделов |
| `@raidkon/unified/serviceBridge` | `raidkon.unified.serviceBridge` | `serviceBridge/` | ⚠️ частично |
| `@raidkon/unified/async` | `raidkon.unified.async` | `async/` | ⚠️ частично |
| `@raidkon/unified/stream` | `raidkon.unified.stream` | `stream/` | 📋 placeholder |
| `@raidkon/unified/fs` | `raidkon.unified.fs` | `fs/` | 📋 roadmap |
| `@raidkon/unified/ufsr` | `raidkon.unified.ufsr` | `ufsr/` | 📋 roadmap |
| `@raidkon/unified/exec` | `raidkon.unified.exec` | `exec/` | 📋 roadmap |
| `@raidkon/unified/deprecated` | — | `deprecated/` | **к удалению** → [drop.md](drop.md) |

---

## Целевой `tsconfig.json`

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "Node16",
    "moduleResolution": "Node16",
    "outDir": "dist",
    "rootDir": "src",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "strict": true,
    "skipLibCheck": true,
    "esModuleInterop": true
  },
  "include": ["src/**/*"]
}
```

| Опция | Зачем |
|-------|-------|
| `rootDir: src` | `dist/` зеркалит структуру `src/` |
| `module: Node16` | суффиксы `.js` в import |
| `declaration` | публикуемые `.d.ts` для потребителей |

Целевая структура `src/`:

```text
src/
├── index.ts
├── async/
├── stream/
├── serviceBridge/
├── fs/
├── ufsr/
├── exec/
└── deprecated/   (удаляется в major)
```

---

## Pipeline сборки

```text
src/**/*.ts
    │  tsc
    ▼
dist/**/*.js
dist/**/*.d.ts
dist/**/*.js.map (optional)
```

| Шаг | Команда | Результат |
|-----|---------|-----------|
| Установка | `npm install` | `node_modules/`, в т.ч. `@msgpack/msgpack` |
| Компиляция | `npm run build` | обновление `dist/` |
| Публикация | `npm publish` | только `files: ["dist"]` |

**Runtime-зависимости:** `@msgpack/msgpack` — wire codec в `serviceBridge/protocol` ([wire.md](../../../docs/socket-bridge/wire.md)). FS/Exec опираются на встроенные модули Node; UFSR — чистый TS поверх `node:fs` для файла-контейнера.

---

## Примеры импорта

```typescript
// Service Bridge
import { Client, Server } from '@raidkon/unified/serviceBridge';

// Async — контракт: PromiseInterface / CallPromiseInterface; реализация: TransportPromise / CallPromise
import { TransportPromise, CallPromise, timeout, sleep } from '@raidkon/unified/async';

// Stream (после реализации)
import { StreamInterface, SocketStream } from '@raidkon/unified/stream';

// FS / UFSR / Exec (после реализации)
import { Path, Entity } from '@raidkon/unified/fs';
import { UfsrFs } from '@raidkon/unified/ufsr';
import { Process, Registry } from '@raidkon/unified/exec';

// Корень
import { Client, timeout, stream } from '@raidkon/unified';
```

Подключение Client:

```typescript
import { Client, timeout } from '@raidkon/unified/serviceBridge';

const client = await Client.connect({ socket: '/tmp/bridge.sock' });
const ack = client.send({ hello: 'world' });
await timeout(ack, 5000);
```

> API `Client.connect` — текущая реализация; контракт предполагает `new Client()` — см. [migrate.md](migrate.md).

---

## Тесты (план)

| Элемент | Статус |
|---------|--------|
| `ts/tests/` | не создан |
| Socket bridge | контракт [`docs/socket-bridge/`](../../../docs/socket-bridge/README.md) |
| UFSR | [`docs/ufsr/`](../../../docs/ufsr/README.md), [example.md](../../../docs/ufsr/example.md) |
| Runner | `node --test` или `vitest` — TBD |

```json
"scripts": {
  "test": "node --test tests/**/*.test.js"
}
```

Тесты по разделам: `tests/serviceBridge/`, `tests/fs/`, `tests/ufsr/`, `tests/exec/`, `tests/stream/`.

---

## Потребление в монорепо

До публикации в npm возможны:

| Способ | Описание |
|--------|----------|
| `file:../ts` | локальная зависимость в `package.json` потребителя |
| workspace protocol | `workspace:*` при npm/pnpm workspaces |
| прямой import | только для внутренней разработки raidkon-unified |

---

## Чеклист перед первым релизом

- [ ] Добавить `package.json`, `tsconfig.json`
- [ ] Синхронизировать `src/` с полным набором модулей serviceBridge ([migrate.md](migrate.md))
- [ ] Реализовать `stream/`, затем `fs/`, `ufsr/`, `exec/` по roadmap
- [ ] Добавить subpath `exports` для каждого готового раздела
- [ ] `npm run build` → чистый `dist/` из `src/`
- [ ] Зафиксировать версию `@msgpack/msgpack`
- [ ] Интеграционные тесты: TS ↔ PHP/Go по socket-bridge, UFSR, FS
- [ ] README npm (краткая ссылка на [docs/README.md](README.md))
