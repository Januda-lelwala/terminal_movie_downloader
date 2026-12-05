import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const exec = promisify(execFile);
test('CLI help, redacted config, and actionable non-TTY/setup errors', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'torrent-cli-test-'));
  const env = { ...process.env, TORRENT_CONFIG: join(directory, 'config.json'), JACKETT_API_KEY: 'hidden-api-key', QBITTORRENT_PASSWORD: 'hidden-password' };
  const help = await exec(process.execPath, ['dist/cli.js', '--help'], { env });
  assert.match(help.stdout, /Usage: torrdown/);
  assert.match(help.stdout, /--mouse/);
  assert.match(help.stdout, /doctor/);
  const config = await exec(process.execPath, ['dist/cli.js', 'config'], { env });
  assert(!config.stdout.includes('hidden-api-key'));
  assert(!config.stdout.includes('hidden-password'));
  await assert.rejects(exec(process.execPath, ['dist/cli.js', 'setup'], { env }), (e: any) => { assert.match(e.stderr, /requires a terminal/); return true; });
  await assert.rejects(exec(process.execPath, ['dist/cli.js', 'search', 'video', '--json', '--sort', 'invalid'], { env }), (e: any) => { assert.match(e.stderr, /--sort must/); return true; });
});
