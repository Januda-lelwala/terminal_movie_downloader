import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import parseTorrent from 'parse-torrent';
import { request, serviceError } from './http.js';

export interface TorrentInput { magnet?: string; data?: Uint8Array; name: string; hash: string }

export async function torrentInput(input: string, timeoutMs: number, signal?: AbortSignal): Promise<TorrentInput> {
  let data: Uint8Array | undefined;
  let name = 'download.torrent';
  let current = input;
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
  try {
    const parsed = await parseTorrent(data ? Buffer.from(data) : current);
    if (!parsed.infoHash || (data && !parsed.files?.length)) throw new Error('No valid torrent metadata.');
    return { data, magnet: data ? undefined : current, name, hash: parsed.infoHash.toLowerCase() };
  } catch { throw new Error('Invalid torrent file or magnet link. The source may have returned an HTML page.'); }
}
