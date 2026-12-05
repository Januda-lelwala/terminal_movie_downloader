import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, access, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { render, cleanup } from 'ink-testing-library';
import WebTorrent from 'webtorrent';
import { defaults } from '../src/config.js';
import { EmbeddedEngine, rpc } from '../src/engine.js';
import { request } from '../src/http.js';
import { App } from '../src/ui.js';
import { server, torrentFixture, tick, until } from './helpers.js';

process.env.TORRENT_STATE_DIR = await mkdtemp(join(tmpdir(), 'torrent-embedded-test-'));
process.env.TORRENT_TEST_OFFLINE = '1';
const config = { ...defaults, downloadLimit: 256 * 1024, seedRatio: -1 };
const engine = new EmbeddedEngine(config);

function content(res: import('node:http').ServerResponse, data: Buffer, range?: string) {
  const match = range?.match(/bytes=(\d+)-(\d*)/);
  if (match) {
    const start = Number(match[1]); const end = match[2] ? Math.min(Number(match[2]), data.length - 1) : data.length - 1;
    res.writeHead(206, { 'content-range': `bytes ${start}-${end}/${data.length}`, 'content-length': end - start + 1 });
    res.end(data.subarray(start, end + 1));
  } else { res.setHeader('content-length', data.length); res.end(data); }
}

test('embedded engine downloads selected video, persists across UI/engine restarts, and keeps files on removal', { timeout: 120000 }, async t => {
  const payload = process.env.TEST_VIDEO_PATH ? await readFile(process.env.TEST_VIDEO_PATH) : Buffer.from(await (await request('https://download.blender.org/peach/trailer/trailer_400p.ogg', {}, 30000)).arrayBuffer());
  const directory = await mkdtemp(join(tmpdir(), 'torrent-native-video-'));
  let torrentData: Buffer;
  const webseed = await server((req, res) => {
    const path = decodeURIComponent(new URL(req.url!, 'http://localhost').pathname);
    if (path === '/file.torrent') { res.end(torrentData); return; }
    content(res, path.endsWith('/extra.txt') ? Buffer.from('unwanted extra file') : payload, req.headers.range);
  });
  t.after(webseed.close);
  const fixture = torrentFixture(`${webseed.url}/`, payload); torrentData = fixture.data;
  t.after(async () => { await engine.remove(fixture.hash).catch(() => {}); await rpc('stop').catch(() => {}); cleanup(); });
  const staged = await engine.stage(`${webseed.url}/file.torrent`, directory);
  assert.equal(staged.files.length, 2);
  await tick(1000);
  assert.equal((await engine.files(fixture.hash))[0].progress, 0, 'metadata staging must not fetch payload');
  await assert.rejects(engine.stage(`${webseed.url}/file.torrent`, directory), /already exists/);
  await assert.rejects(engine.startSelected(staged, []), /at least one/);
  await engine.startSelected(staged, [0]);
  assert.equal((await engine.files(fixture.hash))[1].priority, 0);
  const ui = render(React.createElement(App, { config, initialScreen: 'downloads' }));
  await until(() => ui.lastFrame()?.includes('Open video') || false);
  ui.unmount();
  await until(async () => ((await engine.torrents()).find(x => x.hash === fixture.hash)?.progress || 0) > 0, 30000);
  await engine.pause(fixture.hash);
  const paused = (await engine.torrents()).find(x => x.hash === fixture.hash)!.progress;
  await tick(1000);
  assert.equal((await engine.torrents()).find(x => x.hash === fixture.hash)!.progress, paused);
  await engine.resume(fixture.hash);
  // Stop the bundled process and verify that a new CLI starts it and restores the task.
  const old = await rpc<{ pid: number }>('ping');
  await rpc('stop');
  await until(async () => { try { process.kill(old.pid, 0); return false; } catch { return true; } }, 10000);
  const { stdout } = await promisify(execFile)(process.execPath, ['dist/cli.js', 'downloads', '--json'], { env: process.env });
  assert(JSON.parse(stdout).some((task: { hash: string }) => task.hash === fixture.hash));
  assert.notEqual((await rpc<{ pid: number }>('ping')).pid, old.pid);
  const reopened = render(React.createElement(App, { config, initialScreen: 'downloads' }));
  await until(() => reopened.lastFrame()?.includes('Open video') || false);
  reopened.unmount();
  await until(async () => (await engine.files(fixture.hash))[0]?.progress === 1, 60000);
  const video = await readFile(join(directory, 'Open video', 'trailer.ogv'));
  assert.equal(createHash('sha256').update(video).digest('hex'), createHash('sha256').update(payload).digest('hex'));
  await assert.rejects(access(join(directory, 'Open video', 'extra.txt')));
  await engine.remove(fixture.hash);
  await access(join(directory, 'Open video', 'trailer.ogv'));
  t.diagnostic(`Verified ${payload.length} video bytes with no qBittorrent or Jackett; destination ${directory}.`);
});

test('embedded magnet metadata comes from a TCP peer without downloading payload before selection', { timeout: 90000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'torrent-native-magnet-'));
  const seedDirectory = await mkdtemp(join(tmpdir(), 'torrent-native-seed-'));
  const payload = Buffer.from('Freely distributed metadata test '.repeat(12000));
  const fixture = torrentFixture(undefined, payload);
  await mkdir(join(seedDirectory, 'Open video'));
  await writeFile(join(seedDirectory, 'Open video', 'trailer.ogv'), payload);
  await writeFile(join(seedDirectory, 'Open video', 'extra.txt'), 'unwanted extra file');
  const client = new WebTorrent({ dht: false, tracker: false, lsd: false, utp: false, natUpnp: false, natPmp: false });
  client.on('error', error => assert.fail(String(error)));
  const seed = client.add(fixture.data, { path: seedDirectory });
  await new Promise<void>((resolve, reject) => { seed.once('ready', resolve); seed.once('error', reject); });
  t.after(async () => { await engine.remove(fixture.hash).catch(() => {}); await rpc('stop').catch(() => {}); await new Promise<void>(resolve => client.destroy(() => resolve())); });
  // Exercise the encoded exact-topic form that previously failed before metadata loading.
  const params = new URLSearchParams({ xt: `urn:btih:${fixture.hash}`, dn: 'Open video' });
  const promise = engine.stage(`magnet:?${params}`, directory);
  await until(async () => (await engine.torrents()).some(x => x.hash === fixture.hash), 10000);
  await rpc('peer', { hash: fixture.hash, peer: `127.0.0.1:${(client.address() as { port: number }).port}` });
  const staged = await promise;
  assert.equal(staged.files.length, 2);
  await tick(1000);
  assert.equal((await engine.files(fixture.hash))[0].progress, 0);
  t.diagnostic('TCP magnet metadata verified; selected payload remained at 0%.');
});
