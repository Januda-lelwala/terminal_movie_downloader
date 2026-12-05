import { DirectSearch } from './search.js';
import { EmbeddedEngine } from './engine.js';
import type { Config } from './types.js';
export interface Diagnostic { service: string; ok: boolean; message: string }
export async function doctor(config: Config): Promise<Diagnostic[]> {
  const engine = new EmbeddedEngine(config);
  const provider = new DirectSearch(config);
  const sources = (await provider.sources()).filter(s => !config.sources.length || config.sources.includes(s.id));
  return Promise.all([
    (async () => {
      try { return { service: 'Built-in engine', ok: true, message: await engine.version() }; }
      catch (e) { return { service: 'Built-in engine', ok: false, message: (e as Error).message }; }
    })(),
    ...sources.map(async source => {
      const response = await provider.search('big buck bunny', [source.id]);
      return { service: source.name, ok: !response.warnings.length, message: response.warnings.join('; ') || `Direct search connected (${response.results.length} results).` };
    }),
  ]);
}
