import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createConfession } from '../src/db/confessions.js';
import { openDatabase } from '../src/db/index.js';

const dir = mkdtempSync(join(tmpdir(), 'whisper-num-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('per-guild numbering', () => {
  it('numbers each guild independently starting at 1', () => {
    const db = openDatabase(':memory:');
    const mk = (g: string) => createConfession(db, { guildId: g, status: 'posted', content: 'hi', hasImage: false, encryptAuthor: null }).number;
    expect([mk('a'), mk('a'), mk('b'), mk('a'), mk('b')]).toEqual([1, 2, 1, 3, 2]);
  });

  it('passes the allocated number to the author encryptor (AAD binding)', () => {
    const db = openDatabase(':memory:');
    createConfession(db, { guildId: 'g', status: 'posted', content: 'x', hasImage: false, encryptAuthor: null });
    let seen = 0;
    const c = createConfession(db, { guildId: 'g', status: 'posted', content: 'x', hasImage: false, encryptAuthor: (n) => ((seen = n), `enc-${n}`) });
    expect(seen).toBe(2);
    expect(c.authorEnc).toBe('enc-2');
  });

  it('never hands out duplicate numbers under concurrent inserts from separate processes', async () => {
    const path = join(dir, 'concurrent.db');
    openDatabase(path).close(); // run migrations once up front
    const worker = fileURLToPath(new URL('./fixtures/numberingWorker.ts', import.meta.url));
    const WORKERS = 4;
    const PER = 75;
    const results = await Promise.all(
      Array.from(
        { length: WORKERS },
        () =>
          new Promise<number[]>((resolve, reject) => {
            const child = fork(worker, [path, '999999999999999999', String(PER)], { execArgv: ['--import', 'tsx'] });
            child.once('message', (m) => resolve(m as number[]));
            child.once('error', reject);
            child.once('exit', (code) => code !== 0 && reject(new Error(`worker exited ${code}`)));
          }),
      ),
    );
    const all = results.flat().sort((a, b) => a - b);
    expect(all).toHaveLength(WORKERS * PER);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(Array.from({ length: WORKERS * PER }, (_, i) => i + 1));
  });
});
