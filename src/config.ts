import { mkdir, readFile, rename, writeFile, chmod } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Config } from './types.js';

export const configPath = () => process.env.TORRENT_CONFIG || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'terminal-torrent', 'config.json');
export const defaults: Config = {
  jackettUrl: 'http://127.0.0.1:9117', jackettApiKey: '',
  qbUrl: 'http://127.0.0.1:8080', qbUsername: 'admin', qbPassword: '',
  defaultDirectory: '', sources: [], timeoutMs: 30000,
  downloadLimit: 0, uploadLimit: 0, seedRatio: -2,
};

export function validateConfig(value: unknown): Config {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Config must be a JSON object.');
  const c = { ...defaults, ...value } as Config;
  for (const key of ['jackettUrl', 'qbUrl'] as const) {
    let url: URL;
    try { url = new URL(c[key]); } catch { throw new Error(`${key} must be an HTTP(S) URL.`); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error(`${key} must be an HTTP(S) URL without credentials, query, or fragment.`);
    c[key] = url.toString().replace(/\/$/, '');
  }
  for (const key of ['jackettApiKey', 'qbUsername', 'qbPassword', 'defaultDirectory'] as const) {
    if (typeof c[key] !== 'string') throw new Error(`${key} must be text.`);
  }
  if (!Array.isArray(c.sources) || c.sources.some(s => typeof s !== 'string' || !/^[a-z0-9-]+$/i.test(s))) throw new Error('sources must be an array of indexer IDs.');
  if (!Number.isInteger(c.timeoutMs) || c.timeoutMs < 100 || c.timeoutMs > 300000) throw new Error('timeoutMs must be between 100 and 300000.');
  for (const key of ['downloadLimit', 'uploadLimit'] as const) {
    if (!Number.isSafeInteger(c[key]) || c[key] < 0) throw new Error(`${key} must be a nonnegative integer in bytes/sec.`);
  }
  if (!Number.isFinite(c.seedRatio) || (c.seedRatio < 0 && ![-1, -2].includes(c.seedRatio))) throw new Error('seedRatio must be nonnegative, -1 (unlimited), or -2 (engine default).');
  return c;
}

export async function loadConfig(): Promise<Config> {
  let saved: unknown = {};
  try { saved = JSON.parse(await readFile(configPath(), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot read ${configPath()}: check the JSON and permissions.`); }
  const c = validateConfig(saved);
  const env = { jackettUrl: 'JACKETT_URL', jackettApiKey: 'JACKETT_API_KEY', qbUrl: 'QBITTORRENT_URL', qbUsername: 'QBITTORRENT_USERNAME', qbPassword: 'QBITTORRENT_PASSWORD', defaultDirectory: 'TORRENT_DIRECTORY' } as const;
  for (const [key, name] of Object.entries(env)) if (process.env[name] !== undefined) (c as unknown as Record<string, unknown>)[key] = process.env[name];
  return validateConfig(c);
}

export async function saveConfig(c: Config): Promise<void> {
  validateConfig(c);
  const path = configPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, path);
}
