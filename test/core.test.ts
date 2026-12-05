import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaults, loadConfig, saveConfig, validateConfig } from '../src/config.js';
import { DirectSearch, filterResults, magnet, magnetHash, parseProvider } from '../src/search.js';
import { request } from '../src/http.js';
import { torrentInput } from '../src/torrent-input.js';
import { server, torrentFixture } from './helpers.js';
const hash = '0123456789abcdef0123456789abcdef01234567';
const pirate = (seeds = 12) => JSON.stringify([{ id: '123', name: 'Open Free Video', info_hash: hash, size: '1000', seeders: String(seeds), leechers: '2' }]);

test('direct provider adapters normalize results, hashes, and duplicate torrents', () => {
  const a = parseProvider('thepiratebay', pirate(), 'https://apibay.org');
  const b = parseProvider('yts', JSON.stringify({ status: 'ok', data: { movies: [{ title_long: 'Open Free Video', torrents: [{ hash, seeds: 25, quality: '1080p', size_bytes: 1000 }] }] } }), 'https://example.com');
  assert.equal(a[0].infoHash, hash);
  assert.equal(filterResults([...a, ...b])[0].sourceId, 'yts');
  assert.equal(filterResults([...a, ...b]).length, 1);
  assert.equal(filterResults(a, 'seeds', 13).length, 0);
  assert.equal(filterResults(a, 'title', 0, 'FREE').length, 1);
  assert.equal(magnetHash('magnet:?xt=urn:btih:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), '0'.repeat(40));
  const archive = parseProvider('internetarchive', JSON.stringify({ response: { docs: [{ identifier: 'open-video', title: 'Open video', item_size: 200 }] } }), 'https://archive.org');
  assert.equal(archive[0].url, 'https://archive.org/download/open-video/open-video_archive.torrent');
  const rss = `<rss xmlns:nyaa="https://nyaa.si/xmlns/nyaa"><channel><title>Nyaa</title><item><title>Free video</title><nyaa:infoHash>${hash}</nyaa:infoHash><nyaa:size>1.5 GiB</nyaa:size><nyaa:seeders>5</nyaa:seeders></item></channel></rss>`;
  assert.equal(parseProvider('nyaa', rss, '')[0].size, 1.5 * 1024 ** 3);
  assert.throws(() => parseProvider('yts', '<html>blocked</html>', ''), /invalid JSON/);
});

test('direct multi-source search needs no keys and preserves partial results', async t => {
  const fixture = await server((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/q.php') { assert.equal(url.searchParams.get('q'), 'free video'); res.end(pirate()); return; }
    res.statusCode = 503; res.end();
  });
  t.after(fixture.close);
  const provider = new DirectSearch({ ...defaults, providerUrls: { ...defaults.providerUrls, thepiratebay: fixture.url, yts: fixture.url } });
  assert.equal((await provider.sources()).length, 4);
  const response = await provider.search('free video', ['thepiratebay', 'yts']);
  assert.equal(response.results.length, 1);
  assert.match(response.warnings[0], /YTS:.*503/);
  await assert.rejects(provider.search('video', ['unknown']), /No supported sources/);
});

test('provider-generated magnets are accepted by the real torrent parser', async () => {
  const title = 'Open video + extras & credits';
  const generated = magnet(hash.toUpperCase(), title);
  assert.match(generated, /xt=urn:btih:/);
  const parsed = await torrentInput(generated, 1000);
  assert.equal(parsed.hash, hash);
  assert.equal(new URL(parsed.magnet!).searchParams.get('dn'), title);
  assert.equal(new URL(parsed.magnet!).searchParams.getAll('tr').length, 2);
  const providers = [
    parseProvider('thepiratebay', pirate(), ''),
    parseProvider('yts', JSON.stringify({ status: 'ok', data: { movies: [{ title, torrents: [{ hash, quality: '1080p' }] }] } }), ''),
    parseProvider('nyaa', `<rss xmlns:nyaa="https://nyaa.si/xmlns/nyaa"><channel><title>Search</title><item><title>Free video</title><nyaa:infoHash>${hash}</nyaa:infoHash></item></channel></rss>`, ''),
  ];
  for (const [entry] of providers) assert.equal((await torrentInput(entry.url, 1000)).hash, hash);
});

test('encoded magnets normalize exact topics without losing trackers, web seeds, or names', async () => {
  const params = new URLSearchParams({ xt: `URN:BTIH:${hash.toUpperCase()}`, dn: 'Video + credits & extras', ws: 'https://example.com/video?part=1&format=mp4' });
  params.append('tr', 'udp://tracker.example:1337/announce');
  params.append('tr', 'https://tracker.example/announce?pass=abc+123');
  const parsed = await torrentInput(`  MAGNET:?${params}  `, 1000);
  assert.equal(parsed.hash, hash);
  assert.match(parsed.magnet!, new RegExp(`^magnet:\\?xt=urn:btih:${hash}`));
  const normalized = new URL(parsed.magnet!).searchParams;
  assert.equal(normalized.get('dn'), params.get('dn'));
  assert.deepEqual(normalized.getAll('tr'), params.getAll('tr'));
  assert.equal(normalized.get('ws'), params.get('ws'));
  assert.equal((await torrentInput('magnet:?xt=urn%3Abtih%3A' + 'A'.repeat(32), 1000)).hash, '0'.repeat(40));
  await assert.rejects(torrentInput('magnet:?xt=urn%3Abtih%3Anot-a-hash', 1000), /magnet hash/);
});

test('requests enforce timeouts, cancellation, and response size limits', async t => {
  const fixture = await server((req, res) => {
    if (req.url === '/large') { res.end('too much data'); return; }
    res.writeHead(200); res.write('start');
  });
  t.after(fixture.close);
  await assert.rejects(request(fixture.url, {}, 50), /timed out/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(request(fixture.url, {}, 1000, controller.signal), /cancelled/);
  await assert.rejects(request(`${fixture.url}/large`, {}, 1000, undefined, 5), /too large/);
});

test('config migrates away from service credentials and saves private preferences', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'torrent-config-test-'));
  const oldPath = process.env.TORRENT_CONFIG;
  process.env.TORRENT_CONFIG = join(directory, 'config.json');
  try {
    const migrated = validateConfig({ ...defaults, qbPassword: 'obsolete-secret', jackettApiKey: 'obsolete-key' });
    await saveConfig(migrated);
    assert.equal((await stat(process.env.TORRENT_CONFIG)).mode & 0o777, 0o600);
    assert.equal((await loadConfig()).timeoutMs, defaults.timeoutMs);
    assert(!((await readFile(process.env.TORRENT_CONFIG, 'utf8')).includes('obsolete')));
    assert.throws(() => validateConfig({ ...defaults, timeoutMs: -1 }), /timeoutMs/);
    assert.throws(() => validateConfig({ ...defaults, providerUrls: { yts: 'file:///tmp' } }), /HTTP/);
    assert.throws(() => validateConfig({ ...defaults, seedRatio: -3 }), /seedRatio/);
  } finally { if (oldPath === undefined) delete process.env.TORRENT_CONFIG; else process.env.TORRENT_CONFIG = oldPath; }
});

test('torrent input follows HTTP-to-magnet redirects and rejects HTML', async t => {
  const fixture = await server((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { location: `magnet:?xt=urn%3Abtih%3A${hash}` }); res.end(); return; }
    if (req.url === '/torrent') { res.end(torrentFixture().data); return; }
    res.end('<html>not a torrent</html>');
  });
  t.after(fixture.close);
  assert.equal((await torrentInput(`${fixture.url}/redirect`, 1000)).hash, hash);
  assert.equal((await torrentInput(`${fixture.url}/torrent`, 1000)).hash, torrentFixture().hash);
  await assert.rejects(torrentInput(fixture.url, 1000), /HTML page instead of a torrent/);
});
