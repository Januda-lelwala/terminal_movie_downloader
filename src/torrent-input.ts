import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import parseTorrent from 'parse-torrent';
import { request, serviceError } from './http.js';

export interface TorrentInput { magnet?: string; data?: Uint8Array; name: string; hash: string }

export function normalizeMagnet(input: string): string {
  let params: URLSearchParams;
  try { params = new URL(input).searchParams; }
  catch { throw new Error('Invalid magnet link. Expected magnet:?xt=urn:btih:<info-hash>.'); }
  let validHash = false;
  const entries = [...params].map(([key, value]) => {
    if (key === 'xt') {
      const match = value.match(/^urn:btih:([a-f0-9]{40}|[a-z2-7]{32})$/i);
      if (match) {
        validHash = true;
        const hash = match[1].length === 40 ? match[1].toLowerCase() : match[1].toUpperCase();
        return `xt=urn:btih:${hash}`;
      }
    }
    // Encode each remaining parameter separately, preserving repeated trackers and sources.
    return new URLSearchParams([[key, value]]).toString();
  });
  if (!validHash) throw new Error('Invalid or unsupported magnet hash. Use a BitTorrent v1/hybrid magnet with a 40-character hex or 32-character base32 hash.');
  return `magnet:?${entries.join('&')}`;
}

export async function torrentInput(input: string, timeoutMs: number, signal?: AbortSignal): Promise<TorrentInput> {
  let data: Uint8Array | undefined;
  let name = 'download.torrent';
  let current = input.trim();
  if (/^https?:\/\//i.test(current)) {
    for (let redirects = 0; redirects <= 5; redirects++) {
      const response = await request(current, { redirect: 'manual' }, timeoutMs, signal, 20 * 1024 * 1024);
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) throw new Error('Torrent download returned an invalid redirect.');
        current = new URL(location, current).toString();
        if (/^magnet:/i.test(current)) break;
        if (!/^https?:\/\//i.test(current)) throw new Error('Unsupported torrent download redirect.');
        if (redirects === 5) throw new Error('Too many torrent download redirects.');
        continue;
      }
      if (!response.ok) throw serviceError('Torrent download', response.status);
      data = new Uint8Array(await response.arrayBuffer());
      break;
    }
  } else if (!/^magnet:/i.test(current)) {
    const path = resolve(current);
    const info = await stat(path);
    if (!info.isFile() || info.size > 20 * 1024 * 1024) throw new Error('Choose a torrent file smaller than 20 MiB.');
    data = new Uint8Array(await readFile(path));
    name = basename(path);
  }
  const isMagnet = !data && /^magnet:/i.test(current);
  if (isMagnet) current = normalizeMagnet(current);
  try {
    const parsed = await parseTorrent(data ? Buffer.from(data) : current);
    if (!parsed.infoHash || (data && !parsed.files?.length)) throw new Error('No valid torrent metadata.');
    return { data, magnet: data ? undefined : current, name, hash: parsed.infoHash.toLowerCase() };
  } catch {
    if (isMagnet) throw new Error('Cannot parse this magnet link. Check that its info hash and URL encoding are valid.');
    const prefix = data ? Buffer.from(data.subarray(0, 512)).toString('utf8').trimStart() : '';
    if (/^(?:<!doctype\s+html|<html\b|<head\b|<body\b)/i.test(prefix)) throw new Error('The download returned an HTML page instead of a torrent file. The site may require login or be blocking the request. Try another source or a magnet link.');
    throw new Error('Invalid torrent file. The file does not contain supported BitTorrent v1/hybrid metadata.');
  }
}
