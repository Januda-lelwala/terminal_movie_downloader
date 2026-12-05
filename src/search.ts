import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { createHash } from 'node:crypto';
import { request, safeText, serviceError } from './http.js';
import type { Config, SearchProvider, SearchResponse, SearchResult, Sort, Source } from './types.js';

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false, processEntities: true });
const list = <T>(value: T | T[] | undefined): T[] => value === undefined ? [] : Array.isArray(value) ? value : [value];
const numeric = (value: unknown) => Math.max(0, Number(value) || 0);

function xml(text: string): any {
  if (XMLValidator.validate(text) !== true) throw new Error('Jackett returned invalid XML. Check the service URL.');
  const doc = parser.parse(text);
  if (doc.error) throw new Error('Jackett rejected the request. Check the API key and indexer configuration.');
  return doc;
}

export function magnetHash(url: string): string | undefined {
  try {
    const xt = new URL(url).searchParams.getAll('xt').find(x => /^urn:btih:/i.test(x));
    const hash = xt?.slice(9);
    if (hash && /^[a-f0-9]{40}$/i.test(hash)) return hash.toLowerCase();
    if (hash && /^[a-z2-7]{32}$/i.test(hash)) {
      let bits = '';
      for (const c of hash.toUpperCase()) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
      return Buffer.from(bits.match(/.{8}/g)!.map(b => parseInt(b, 2))).toString('hex');
    }
  } catch { /* Invalid download link. */ }
}

export function parseResults(text: string, source: Source): SearchResult[] {
  const doc = xml(text);
  if (!doc.rss?.channel) throw new Error('Jackett returned an unexpected search response.');
  return list<any>(doc.rss.channel.item).flatMap(item => {
    const attrs = Object.fromEntries(list<any>(item['torznab:attr']).map(a => [a['@_name'], a['@_value']]));
    const url = String(attrs.magneturl || item.enclosure?.['@_url'] || item.link || '');
    if (!/^(magnet:\?|https?:\/\/)/i.test(url)) return [];
    const rawHash = String(attrs.infohash || magnetHash(url) || '').toLowerCase();
    const infoHash = /^[a-f0-9]{40}$/i.test(rawHash) ? rawHash : undefined;
    return [{
      id: infoHash || createHash('sha256').update(url).digest('hex'),
      title: safeText(item.title), size: numeric(item.size || item.enclosure?.['@_length']),
      seeds: numeric(attrs.seeders), peers: numeric(attrs.peers),
      source: source.name, sourceId: source.id, url, infoHash,
    }];
  });
}

export function filterResults(results: SearchResult[], sort: Sort = 'seeds', minSeeds = 0, filter = ''): SearchResult[] {
  const unique = new Map<string, SearchResult>();
  for (const r of results) {
    const existing = unique.get(r.id);
    if (!existing || r.seeds > existing.seeds) unique.set(r.id, r);
  }
  return [...unique.values()].filter(r => r.seeds >= minSeeds && r.title.toLowerCase().includes(filter.toLowerCase())).sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title) : b[sort] - a[sort] || a.title.localeCompare(b.title));
}

export class Jackett implements SearchProvider {
  constructor(private config: Config) {}
  private async get(id: string, params: Record<string, string>, signal?: AbortSignal): Promise<string> {
    if (!this.config.jackettApiKey) throw new Error('Set the Jackett API key in settings or run torrent setup.');
    const url = new URL(`${this.config.jackettUrl}/api/v2.0/indexers/${encodeURIComponent(id)}/results/torznab/api`);
    url.search = new URLSearchParams({ ...params, apikey: this.config.jackettApiKey }).toString();
    const response = await request(url, {}, this.config.timeoutMs, signal);
    if (!response.ok) throw serviceError('Jackett', response.status);
    return response.text();
  }
  async sources(signal?: AbortSignal): Promise<Source[]> {
    const doc = xml(await this.get('all', { t: 'indexers', configured: 'true' }, signal));
    if (!Object.hasOwn(doc, 'indexers')) throw new Error('Jackett returned an unexpected indexer response.');
    return list<any>(doc.indexers.indexer).map(i => ({ id: String(i['@_id']), name: safeText(i.title) }));
  }
  async search(query: string, ids = this.config.sources, signal?: AbortSignal): Promise<SearchResponse> {
    if (!query.trim()) return { results: [], warnings: [] };
    const configured = await this.sources(signal);
    const sources = configured.filter(s => !ids.length || ids.includes(s.id));
    const warnings = ids.filter(id => !configured.some(s => s.id === id)).map(id => `${id}: indexer is not configured in Jackett.`);
    if (!sources.length) throw new Error('No selected indexers are configured. Add sources in Jackett, then check settings.');
    const results: SearchResult[] = [];
    // Bound concurrency while allowing partial results when an indexer fails.
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, sources.length) }, async () => {
      while (next < sources.length && !signal?.aborted) {
        const source = sources[next++];
        try { results.push(...parseResults(await this.get(source.id, { t: 'search', q: query }, signal), source)); }
        catch (error) { warnings.push(`${source.name}: ${(error as Error).message}`); }
      }
    }));
    if (signal?.aborted) throw new Error('Search cancelled.');
    return { results: filterResults(results), warnings };
  }
}
