import { Jackett } from './search.js';
import { QBittorrent } from './qbittorrent.js';
import type { Config } from './types.js';

export interface Diagnostic { service: string; ok: boolean; message: string }
export async function doctor(config: Config): Promise<Diagnostic[]> {
  return Promise.all([
    (async () => {
      try { return { service: 'qBittorrent', ok: true, message: await new QBittorrent(config).version() }; }
      catch (e) { return { service: 'qBittorrent', ok: false, message: (e as Error).message }; }
    })(),
    (async () => {
      try {
        const sources = await new Jackett(config).sources();
        return { service: 'Jackett', ok: sources.length > 0, message: sources.length ? `${sources.length} configured indexer(s): ${sources.map(s => s.name).join(', ')}` : 'Connected, but no indexers configured. Add them in the Jackett dashboard.' };
      } catch (e) { return { service: 'Jackett', ok: false, message: (e as Error).message }; }
    })(),
  ]);
}
