import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaults, loadConfig, saveConfig, validateConfig } from '../src/config.js';
import { Jackett, filterResults, magnetHash, parseResults } from '../src/search.js';
import { request } from '../src/http.js';
import { torrentInput } from '../src/torrent-input.js';
import { QBittorrent } from '../src/qbittorrent.js';
import { body, server, torrentFixture } from './helpers.js';

const hash = '0123456789abcdef0123456789abcdef01234567';
const resultXml = (seeds = 12) => `<?xml version="1.0"?><rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel><item><title>Open &amp; Free Video</title><size>1000</size><enclosure url="magnet:?xt=urn:btih:${hash}"/><torznab:attr name="seeders" value="${seeds}"/><torznab:attr name="peers" value="20"/></item></channel></rss>`;

test('search parses Torznab, normalizes hashes, deduplicates, sorts and filters', () => {
  const a = parseResults(resultXml(), { id: 'a', name: 'First' });
  const b = parseResults(resultXml(25), { id: 'b', name: 'Second' });
  assert.equal(a[0].title, 'Open & Free Video');
  assert.equal(a[0].infoHash, hash);
  assert.equal(filterResults([...a, ...b])[0].sourceId, 'b');
  assert.equal(filterResults([...a, ...b]).length, 1);
  assert.equal(filterResults(a, 'seeds', 13).length, 0);
  assert.equal(filterResults(a, 'title', 0, 'FREE').length, 1);
  assert.equal(magnetHash('magnet:?xt=urn:btih:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), '0'.repeat(40));
  assert.throws(() => parseResults('<html>broken', { id: 'x', name: 'x' }), /invalid XML/);
});

test('Jackett discovery and parallel search preserve results when one source fails', async t => {
  const fixture = await server((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    assert.equal(url.searchParams.get('apikey'), 'private-key');
    if (url.searchParams.get('t') === 'indexers') { res.end('<indexers><indexer id="good"><title>Good</title></indexer><indexer id="bad"><title>Bad</title></indexer></indexers>'); return; }
    assert.equal(url.searchParams.get('q'), 'free video');
    if (url.pathname.includes('/bad/')) { res.statusCode = 503; res.end(); return; }
    res.end(resultXml());
  });
  t.after(fixture.close);
  const provider = new Jackett({ ...defaults, jackettUrl: fixture.url, jackettApiKey: 'private-key' });
  assert.equal((await provider.sources()).length, 2);
  const response = await provider.search('free video');
  assert.equal(response.results.length, 1);
  assert.match(response.warnings[0], /Bad:.*503/);
  assert(!JSON.stringify(response.warnings).includes('private-key'));
});

test('requests enforce timeouts, cancellation, and response size limits', async t => {
  const fixture = await server((req, res) => {
    if (req.url === '/large') { res.end('too much data'); return; }
    res.writeHead(200); res.write('start');
  });
  t.after(fixture.close);
  await assert.rejects(request(fixture.url, {}, 50), /timed out/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(request(fixture.url, {}, 1000, controller.signal), /cancelled/);
  await assert.rejects(request(`${fixture.url}/large`, {}, 1000, undefined, 5), /too large/);
});

test('Jackett accepts an empty configured-indexer response', async t => {
  const fixture = await server((_req, res) => res.end('<?xml version="1.0"?><indexers />'));
  t.after(fixture.close);
  const provider = new Jackett({ ...defaults, jackettUrl: fixture.url, jackettApiKey: 'test' });
  assert.deepEqual(await provider.sources(), []);
  await assert.rejects(provider.search('video'), /No selected indexers/);
});

test('config validates settings and writes private credentials atomically', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'torrent-config-test-'));
  const oldPath = process.env.TORRENT_CONFIG;
  process.env.TORRENT_CONFIG = join(directory, 'config.json');
  try {
    await saveConfig({ ...defaults, qbPassword: 'secret' });
    assert.equal((await stat(process.env.TORRENT_CONFIG)).mode & 0o777, 0o600);
    assert.equal((await loadConfig()).qbPassword, 'secret');
    assert.match(await readFile(process.env.TORRENT_CONFIG, 'utf8'), /secret/);
    assert.throws(() => validateConfig({ ...defaults, timeoutMs: -1 }), /timeoutMs/);
    assert.throws(() => validateConfig({ ...defaults, qbUrl: 'file:///tmp' }), /HTTP/);
    assert.throws(() => validateConfig({ ...defaults, seedRatio: -3 }), /seedRatio/);
  } finally { if (oldPath === undefined) delete process.env.TORRENT_CONFIG; else process.env.TORRENT_CONFIG = oldPath; }
});

test('torrent input follows HTTP-to-magnet redirects and rejects HTML', async t => {
  const fixture = await server((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { location: `magnet:?xt=urn:btih:${hash}` }); res.end(); return; }
    if (req.url === '/torrent') { res.end(torrentFixture().data); return; }
    res.end('<html>not a torrent</html>');
  });
  t.after(fixture.close);
  assert.equal((await torrentInput(`${fixture.url}/redirect`, 1000)).hash, hash);
  assert.equal((await torrentInput(`${fixture.url}/torrent`, 1000)).hash, torrentFixture().hash);
  await assert.rejects(torrentInput(fixture.url, 1000), /Invalid torrent/);
});

for (const version of ['v4.6.3', 'v5.1.0']) test(`qBittorrent ${version} authenticates, stages paused files and applies selection before starting`, async t => {
  const calls: { path: string; data: string }[] = [];
  let tag = '';
  let logins = 0;
  let expired = false;
  const fixture = await server(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const path = url.pathname.replace('/api/v2/', '');
    const data = await body(req);
    calls.push({ path, data });
    if (path === 'auth/login') { logins++; res.setHeader('set-cookie', 'SID=test-session; HttpOnly'); res.end('Ok.'); return; }
    assert.match(req.headers.cookie || '', /SID=test-session/);
    assert(req.headers.referer?.startsWith(fixture.url));
    if (path === 'app/version' && !expired) { expired = true; res.statusCode = 403; res.end(); return; }
    if (path === 'app/version') { res.end(version); return; }
    if (path === 'torrents/add') {
      tag = data.match(/terminal-torrent-staging-[a-f0-9-]+/)![0];
      assert.match(data, /name="(?:paused|stopped)"\r\n\r\ntrue/);
      res.end('Ok.'); return;
    }
    if (path === 'torrents/info') { res.end(JSON.stringify(tag ? [{ hash: torrentFixture().hash, tags: tag, state: version.startsWith('v5') ? 'stoppedDL' : 'pausedDL', name: 'Open video', save_path: '/tmp/destination' }] : [])); return; }
    if (path === 'torrents/files') { res.end(JSON.stringify([{ index: 0, name: 'trailer.ogv', size: 30, priority: 1 }, { index: 1, name: 'extra.txt', size: 19, priority: 1 }])); return; }
    res.end();
  });
  t.after(fixture.close);
  const download = await server((_req, res) => res.end(torrentFixture().data));
  t.after(download.close);
  const engine = new QBittorrent({ ...defaults, qbUrl: fixture.url, qbPassword: 'secret', downloadLimit: 100, uploadLimit: 50, seedRatio: 1 });
  const staged = await engine.stage(download.url, join(tmpdir(), 'torrent-unit-destination'));
  await assert.rejects(engine.startSelected(staged, []), /at least one/);
  await engine.startSelected(staged, [0]);
  assert.equal(logins, 2);
  const prios = calls.filter(c => c.path === 'torrents/filePrio');
  assert.equal(new URLSearchParams(prios[0].data).get('id'), '1');
  assert.equal(new URLSearchParams(prios[0].data).get('priority'), '0');
  assert.equal(new URLSearchParams(prios[1].data).get('priority'), '1');
  const start = calls.findIndex(c => c.path === `torrents/${version.startsWith('v5') ? 'start' : 'resume'}`);
  assert(start > calls.findIndex(c => c.path === 'torrents/filePrio'));
  assert(calls.some(c => c.path === 'torrents/setShareLimits' && c.data.includes('ratioLimit=1')));
  assert(calls.some(c => c.path === 'torrents/removeTags'));
  await engine.remove(staged.torrent.hash);
  assert.match(calls.at(-1)!.data, /deleteFiles=false/);
});
