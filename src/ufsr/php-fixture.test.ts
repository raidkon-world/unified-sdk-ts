import fs from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { initPathHash, UfsrFs } from './index.js';

const DEFAULT_PHP_UFSR_FIXTURE =
  '/var/www/zetep/zetep-workspace/server/module-data-bridge/php-crypt/tests/glob/stub-ufsr/app.ufsr';

const PACK_MOUNT = '/container/app';

function resolvePhpUfsrFixture(): string | null {
  if (process.env.SKIP_UFSR_FIXTURE === '1') return null;
  const candidate = process.env.RAIDKON_UFSR_FIXTURE ?? DEFAULT_PHP_UFSR_FIXTURE;
  return fs.existsSync(candidate) ? candidate : null;
}

const fixturePath = resolvePhpUfsrFixture();

describe.skipIf(fixturePath === null)('php ufsr cross-read', () => {
  beforeAll(async () => {
    await initPathHash();
  });

  it('reads real PHP-packed app.ufsr (wire 0.0.1 cross-language)', () => {
    const ufsr = UfsrFs.fromFile(fixturePath!, PACK_MOUNT, false);

    expect(ufsr.getImagePath()).toBe(fixturePath);
    expect(ufsr.getRootDir()).toBe(PACK_MOUNT);
    expect(ufsr.isOwn(`${PACK_MOUNT}/composer.json`)).toBe(true);

    const rootEntries = ufsr.entities(PACK_MOUNT);
    expect(rootEntries.length).toBeGreaterThan(0);

    const fileEntry = rootEntries.find((entry) => ufsr.getInfo(entry).isFile());
    expect(fileEntry).toBeDefined();

    const content = ufsr.getContent(fileEntry!);
    expect(content).not.toBeNull();
    expect(content!.length).toBeGreaterThan(0);

    expect(ufsr.getInfo(fileEntry!).getSize()).toBeGreaterThan(0);
    expect(ufsr.hash(fileEntry!, 'sha256')).toMatch(/^[a-f0-9]{64}$/);
  });
});
