import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { render, cleanup } from 'ink-testing-library';
import { defaults } from '../src/config.js';
import { QBittorrent, isStopped } from '../src/qbittorrent.js';
import { request } from '../src/http.js';
import { App } from '../src/ui.js';
import { server, torrentFixture, tick, until } from './helpers.js';

// Use a dedicated qBittorrent instance: this test creates and removes one task.
test('real engine: selected video downloads to destination, survives UI restart, and keeps files on removal', { timeout: 120000 }, async t => {
  if (!process.env.QBITTORRENT_TEST_URL) throw new Error('Set QBITTORRENT_TEST_URL and QBITTORRENT_TEST_PASSWORD for an isolated qBittorrent 4.6+ instance.');
  const payload = process.env.TEST_VIDEO_PATH ? await readFile(process.env.TEST_VIDEO_PATH) : Buffer.from(await (await request('https://download.blender.org/peach/trailer/trailer_400p.ogg', {}, 30000)).arrayBuffer());
  const directory = await mkdtemp(join(tmpdir(), 'torrent-real-download-'));
  const config = { ...defaults, qbUrl: process.env.QBITTORRENT_TEST_URL, qbUsername: process.env.QBITTORRENT_TEST_USERNAME || 'admin', qbPassword: process.env.QBITTORRENT_TEST_PASSWORD || '', downloadLimit: 256 * 1024 };
  const engine = new QBittorrent(config);
  let torrentData: Buffer;
  const webseed = await server((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url!, 'http://localhost').pathname);
    if (pathname === '/file.torrent') { res.end(torrentData); return; }
    let content: Buffer;
    if (pathname.endsWith('/trailer.ogv')) content = payload;
    else if (pathname.endsWith('/extra.txt')) content = Buffer.from('unwanted extra file');
    else { res.statusCode = 404; res.end(); return; }
    const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
    res.setHeader('accept-ranges', 'bytes');
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), content.length - 1) : content.length - 1;
      res.writeHead(206, { 'content-range': `bytes ${start}-${end}/${content.length}`, 'content-length': end - start + 1 });
      res.end(content.subarray(start, end + 1));
    } else { res.setHeader('content-length', content.length); res.end(content); }
  });
  t.after(webseed.close);
  const fixture = torrentFixture(`${webseed.url}/`, payload);
  torrentData = fixture.data;
  t.after(async () => { await engine.remove(fixture.hash); cleanup(); });
  t.diagnostic(`engine ${await engine.version()}, destination ${directory}`);
  const staged = await engine.stage(`${webseed.url}/file.torrent`, directory);
  assert(isStopped(staged.torrent));
  assert.equal(staged.files.length, 2);
  assert.equal(staged.files[0].progress, 0);
  await tick(1000);
  const paused = (await engine.torrents()).find(x => x.hash === fixture.hash)!;
  assert.equal(paused.progress, 0, 'staging must not download video payload');
  await engine.startSelected(staged, [0]);
  assert.equal((await engine.files(fixture.hash))[1].priority, 0);

  // Open and close the actual Ink UI while the independent engine downloads.
  const ui = render(React.createElement(App, { config, initialScreen: 'downloads' }));
  await until(() => ui.lastFrame()?.includes('Open video') || false);
  ui.unmount();
  await until(async () => ((await engine.torrents()).find(x => x.hash === fixture.hash)?.progress || 0) > 0, 30000);
  const before = (await engine.torrents()).find(x => x.hash === fixture.hash)!.progress;
  await until(async () => ((await engine.torrents()).find(x => x.hash === fixture.hash)?.progress || 0) > before, 30000);
  const reopened = render(React.createElement(App, { config, initialScreen: 'downloads' }));
  await until(() => reopened.lastFrame()?.includes('Open video') || false);
  reopened.unmount();
  await until(async () => (await engine.files(fixture.hash))[0]?.progress === 1, 60000);
  const video = await readFile(join(directory, 'Open video', 'trailer.ogv'));
  assert.equal(createHash('sha256').update(video).digest('hex'), createHash('sha256').update(payload).digest('hex'));
  await assert.rejects(access(join(directory, 'Open video', 'extra.txt')));
  await engine.pause(fixture.hash);
  await until(async () => isStopped((await engine.torrents()).find(x => x.hash === fixture.hash)!));
  await engine.resume(fixture.hash);
  const { stdout } = await promisify(execFile)(process.execPath, ['dist/cli.js', 'downloads', '--json'], { env: { ...process.env, QBITTORRENT_URL: config.qbUrl, QBITTORRENT_USERNAME: config.qbUsername, QBITTORRENT_PASSWORD: config.qbPassword } });
  assert(JSON.parse(stdout).some((task: { hash: string }) => task.hash === fixture.hash));
  await engine.remove(fixture.hash);
  await until(async () => !(await engine.torrents()).some(x => x.hash === fixture.hash));
  await access(join(directory, 'Open video', 'trailer.ogv'));
  t.diagnostic(`Verified ${payload.length} video bytes; unselected extra.txt omitted; download persisted across two UI sessions.`);
});

test('real magnet: retrieves metadata from a peer and stops before downloading payload', { timeout: 120000, skip: !process.env.QBITTORRENT_SEED_URL }, async t => {
  const config = { ...defaults, qbUrl: process.env.QBITTORRENT_TEST_URL!, qbPassword: process.env.QBITTORRENT_TEST_PASSWORD || '', qbUsername: process.env.QBITTORRENT_TEST_USERNAME || 'admin' };
  const target = new QBittorrent(config);
  const seeder = new QBittorrent({ ...config, qbUrl: process.env.QBITTORRENT_SEED_URL!, qbPassword: process.env.QBITTORRENT_SEED_PASSWORD || config.qbPassword });
  const payload = Buffer.from('Open video metadata test '.repeat(40000));
  const directory = await mkdtemp(join(tmpdir(), 'torrent-magnet-target-'));
  const seedDirectory = await mkdtemp(join(tmpdir(), 'torrent-magnet-seed-'));
  let torrentData: Buffer;
  const webseed = await server((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url!, 'http://localhost').pathname);
    if (pathname === '/torrent') { res.end(torrentData); return; }
    const content = pathname.endsWith('extra.txt') ? Buffer.from('unwanted extra file') : payload;
    const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
    if (range) {
      const start = Number(range[1]); const end = range[2] ? Math.min(Number(range[2]), content.length - 1) : content.length - 1;
      res.writeHead(206, { 'content-range': `bytes ${start}-${end}/${content.length}`, 'content-length': end - start + 1 });
      res.end(content.subarray(start, end + 1));
    } else res.end(content);
  });
  t.after(webseed.close);
  const fixture = torrentFixture(`${webseed.url}/`, payload);
  torrentData = fixture.data;
  t.after(async () => { await target.remove(fixture.hash); await seeder.remove(fixture.hash); });
  const seed = await seeder.stage(`${webseed.url}/torrent`, seedDirectory);
  await seeder.startSelected(seed, seed.files.map(f => f.index));
  await until(async () => (await seeder.torrents()).find(x => x.hash === fixture.hash)?.progress === 1, 30000);
  const magnet = `magnet:?xt=urn:btih:${fixture.hash}&dn=Open%20video`;
  const staged = await target.stage(magnet, directory, undefined, async torrent => {
    await target.api('torrents/addPeers', new URLSearchParams({ hashes: torrent.hash, peers: process.env.QBITTORRENT_SEED_PEER || '127.0.0.1:16881' }));
  });
  assert.equal(staged.files.length, 2);
  assert(isStopped(staged.torrent));
  assert.equal(staged.torrent.progress, 0);
  await tick(1500);
  assert.equal((await target.torrents()).find(x => x.hash === fixture.hash)?.progress, 0);
  t.diagnostic('Magnet metadata received through a local BitTorrent peer; payload remained at 0%.');
});
