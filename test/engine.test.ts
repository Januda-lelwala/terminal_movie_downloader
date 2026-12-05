import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

test('concurrent CLI calls share one bundled engine and recover from an immediate stop/restart', { timeout: 30000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'torrent-engine-lifecycle-'));
  const env = { ...process.env, TORRENT_STATE_DIR: directory, TORRENT_TEST_OFFLINE: '1' };
  const run = (...args: string[]) => exec(process.execPath, ['dist/cli.js', ...args], { env });
  try {
    const listings = await Promise.all(Array.from({ length: 4 }, () => run('downloads', '--json')));
    listings.forEach(r => assert.deepEqual(JSON.parse(r.stdout), []));
    const first = JSON.parse((await run('engine', 'status')).stdout);
    assert(first.pid > 0);
    assert.equal((await stat(join(directory, 'engine.sock'))).mode & 0o777, 0o600);
    await run('engine', 'stop');
    await run('downloads', '--json');
    const second = JSON.parse((await run('engine', 'status')).stdout);
    assert(second.pid > 0);
    assert.notEqual(second.pid, first.pid);
  } finally { await run('engine', 'stop'); }
});
