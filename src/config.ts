import { mkdir, readFile, rename, writeFile, chmod } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Config } from './types.js';

export const configPath = () => process.env.TORRENT_CONFIG || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'terminal-torrent', 'config.json');
export const stateDirectory = () => process.env.TORRENT_STATE_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'terminal-torrent');
export const defaults: Config = {
  providerUrls: { thepiratebay: 'https://apibay.org', yts: 'https://movies-api.accel.li', internetarchive: 'https://archive.org', nyaa: 'https://nyaa.si' },
  defaultDirectory: '', sources: [], timeoutMs: 15000,
  downloadLimit: 0, uploadLimit: 0, seedRatio: -2,
};
export function validateConfig(value: unknown): Config {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Config must be a JSON object.');
  const input = value as Record<string, unknown>;
  // Drop obsolete service credentials instead of carrying them into the new config.
  const c = Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => [key, input[key] ?? fallback])) as unknown as Config;
  c.providerUrls = { ...defaults.providerUrls, ...c.providerUrls };
  for (const [key, value] of Object.entries(c.providerUrls)) {
    let url: URL;
    try { url = new URL(value); } catch { throw new Error(`Provider ${key} needs an HTTP(S) base URL.`); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error(`Provider ${key} needs an HTTP(S) URL without credentials, query, or fragment.`);
    c.providerUrls[key] = url.toString().replace(/\/$/, '');
  }
  if (typeof c.defaultDirectory !== 'string') throw new Error('defaultDirectory must be text.');
  if (!Array.isArray(c.sources) || c.sources.some(s => typeof s !== 'string' || !/^[a-z0-9-]+$/i.test(s))) throw new Error('sources must be an array of provider IDs.');
  if (!Number.isInteger(c.timeoutMs) || c.timeoutMs < 100 || c.timeoutMs > 300000) throw new Error('timeoutMs must be between 100 and 300000.');
  for (const key of ['downloadLimit', 'uploadLimit'] as const) if (!Number.isSafeInteger(c[key]) || c[key] < 0) throw new Error(`${key} must be a nonnegative integer in bytes/sec.`);
  if (!Number.isFinite(c.seedRatio) || (c.seedRatio < 0 && ![-1, -2].includes(c.seedRatio))) throw new Error('seedRatio must be nonnegative, -1 (unlimited), or -2 (default ratio of 1).');
  return c;
}
export async function loadConfig(): Promise<Config> {
  let saved: unknown = {};
  try { saved = JSON.parse(await readFile(configPath(), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot read ${configPath()}: check the JSON and permissions.`); }
  const c = validateConfig(saved);
  if (process.env.TORRENT_DIRECTORY !== undefined) c.defaultDirectory = process.env.TORRENT_DIRECTORY;
  return validateConfig(c);
}
export async function saveConfig(c: Config): Promise<void> {
  const valid = validateConfig(c);
  const path = configPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(valid, null, 2)}\n`, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, path);
}
