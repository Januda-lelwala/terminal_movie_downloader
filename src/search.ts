import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { createHash } from 'node:crypto';
import { request, safeText, serviceError } from './http.js';
import type { Config, SearchProvider, SearchResponse, SearchResult, Sort, Source } from './types.js';

export const builtInSources: Source[] = [
  { id: 'thepiratebay', name: 'The Pirate Bay' }, { id: 'yts', name: 'YTS' },
  { id: 'internetarchive', name: 'Internet Archive' }, { id: 'nyaa', name: 'Nyaa' },
];
const trackers = ['udp://tracker.opentrackr.org:1337/announce', 'udp://open.demonii.com:1337/announce'];
export function magnet(hash: string, title: string): string {
  const params = new URLSearchParams({ dn: title });
  for (const tracker of trackers) params.append('tr', tracker);
  // magnet-uri expects the exact-topic URN literally; URLSearchParams encodes its colons.
  return `magnet:?xt=urn:btih:${hash.toLowerCase()}&${params}`;
}
export function magnetHash(url: string): string | undefined {
  try {
    const hash = new URL(url).searchParams.getAll('xt').find(x => /^urn:btih:/i.test(x))?.slice(9);
    if (hash && /^[a-f0-9]{40}$/i.test(hash)) return hash.toLowerCase();
    if (hash && /^[a-z2-7]{32}$/i.test(hash)) {
      let bits = '';
      for (const c of hash.toUpperCase()) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
      return Buffer.from(bits.match(/.{8}/g)!.map(b => parseInt(b, 2))).toString('hex');
    }
  } catch { /* Invalid link. */ }
}
const numeric = (value: unknown) => Math.max(0, Number(value) || 0);
const array = <T>(value: T | T[] | undefined): T[] => value === undefined ? [] : Array.isArray(value) ? value : [value];
function result(sourceId: string, title: string, url: string, size: unknown, seeds: unknown = 0, peers: unknown = 0): SearchResult {
  const infoHash = magnetHash(url);
  return { id: infoHash || createHash('sha256').update(url).digest('hex'), title: safeText(title), url, size: numeric(size), seeds: numeric(seeds), peers: numeric(peers), sourceId, source: builtInSources.find(s => s.id === sourceId)!.name, infoHash };
}
export function parseProvider(id: string, text: string, base: string): SearchResult[] {
  if (id === 'nyaa') {
    if (XMLValidator.validate(text) !== true) throw new Error('Provider returned invalid RSS.');
    const doc = new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(text);
    if (!doc.rss?.channel) throw new Error('Provider returned an unexpected RSS response.');
    return array<any>(doc.rss.channel.item).flatMap(item => {
      const hash = String(item['nyaa:infoHash'] || '');
      const size = String(item['nyaa:size'] || '').match(/([\d.]+)\s*([KMGT]i?B)/i);
      const length = size ? Number(size[1]) * 1024 ** ('KMGT'.indexOf(size[2][0].toUpperCase()) + 1) : 0;
      return /^[a-f0-9]{40}$/i.test(hash) ? [result(id, item.title, magnet(hash, item.title), length, item['nyaa:seeders'], item['nyaa:leechers'])] : [];
    });
  }
  let doc: any;
  try { doc = JSON.parse(text); } catch { throw new Error('Provider returned HTML or invalid JSON; the site may be unavailable.'); }
  if (id === 'thepiratebay') {
    if (!Array.isArray(doc)) throw new Error('Unexpected Pirate Bay API response.');
    return doc.flatMap(item => /^[a-f0-9]{40}$/i.test(item.info_hash) && item.id !== '0' && item.name !== 'No results returned' ? [result(id, item.name, magnet(item.info_hash, item.name), item.size, item.seeders, item.leechers)] : []);
  }
  if (id === 'yts') {
    if (doc.status !== 'ok') throw new Error('YTS API rejected the search.');
    return array<any>(doc.data?.movies).flatMap(movie => array<any>(movie.torrents).flatMap(t => /^[a-f0-9]{40}$/i.test(t.hash) ? [result(id, `${movie.title_long || movie.title} ${t.quality || ''} ${t.type || ''}`, magnet(t.hash, movie.title_long || movie.title), t.size_bytes, t.seeds, t.peers)] : []));
  }
  if (id === 'internetarchive') {
    if (!Array.isArray(doc.response?.docs)) throw new Error('Unexpected Internet Archive response.');
    return doc.response.docs.map((item: any) => result(id, item.title || item.identifier, `${base}/download/${encodeURIComponent(item.identifier)}/${encodeURIComponent(item.identifier)}_archive.torrent`, item.item_size));
  }
  throw new Error('Unknown provider.');
}
export function filterResults(results: SearchResult[], sort: Sort = 'seeds', minSeeds = 0, filter = ''): SearchResult[] {
  const unique = new Map<string, SearchResult>();
  for (const r of results) { const old = unique.get(r.id); if (!old || r.seeds > old.seeds) unique.set(r.id, r); }
  return [...unique.values()].filter(r => r.seeds >= minSeeds && r.title.toLowerCase().includes(filter.toLowerCase())).sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title) : b[sort] - a[sort] || a.title.localeCompare(b.title));
}
export class DirectSearch implements SearchProvider {
  constructor(private config: Config) {}
  async sources(): Promise<Source[]> { return builtInSources; }
  async search(query: string, ids = this.config.sources, signal?: AbortSignal): Promise<SearchResponse> {
    if (!query.trim()) return { results: [], warnings: [] };
    const selected = builtInSources.filter(s => !ids.length || ids.includes(s.id));
    const warnings = ids.filter(id => !builtInSources.some(s => s.id === id)).map(id => `${id}: unsupported source. Run torrdown sources for available IDs.`);
    if (!selected.length) throw new Error('No supported sources selected. Run torrdown sources to list them.');
    const results: SearchResult[] = [];
    await Promise.all(selected.map(async source => {
      const base = this.config.providerUrls[source.id];
      const url = new URL(base);
      if (source.id === 'thepiratebay') { url.pathname = `${url.pathname.replace(/\/$/, '')}/q.php`; url.search = new URLSearchParams({ q: query, cat: '0' }).toString(); }
      if (source.id === 'yts') { url.pathname = `${url.pathname.replace(/\/$/, '')}/api/v2/list_movies.json`; url.search = new URLSearchParams({ query_term: query, limit: '50', sort_by: 'seeds' }).toString(); }
      if (source.id === 'internetarchive') {
        url.pathname = `${url.pathname.replace(/\/$/, '')}/advancedsearch.php`;
        const escaped = query.replace(/[+\-&|!(){}\[\]^"~*?:\\/]/g, ' ').trim();
        url.search = new URLSearchParams({ q: `(${escaped}) AND mediatype:movies AND format:"Archive BitTorrent"`, output: 'json', rows: '50' }).toString();
        for (const field of ['identifier', 'title', 'item_size']) url.searchParams.append('fl[]', field);
      }
      if (source.id === 'nyaa') url.search = new URLSearchParams({ page: 'rss', q: query, c: '0_0', f: '0' }).toString();
      try {
        const response = await request(url, { headers: { 'User-Agent': 'terminal-torrent/0.2', Accept: source.id === 'nyaa' ? 'application/rss+xml' : 'application/json' } }, this.config.timeoutMs, signal);
        if (!response.ok) throw serviceError(source.name, response.status);
        results.push(...parseProvider(source.id, await response.text(), base));
      } catch (error) { warnings.push(`${source.name}: ${(error as Error).message}`); }
    }));
    if (signal?.aborted) throw new Error('Search cancelled.');
    return { results: filterResults(results), warnings };
  }
}
