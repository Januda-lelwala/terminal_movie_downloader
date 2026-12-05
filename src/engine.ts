import { connect } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdir, open } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { stateDirectory } from './config.js';
import type { Config, StagedTorrent, Torrent, TorrentFile } from './types.js';

// These predicates do not import WebTorrent into the foreground CLI.
export const stagePrefix = 'terminal-torrent-staging-';
export const isStaged = (t: Torrent) => t.tags.startsWith(stagePrefix);
export const isStopped = (t: Torrent) => t.state.startsWith('paused');

export function rpc<T>(method: string, args: unknown = {}, signal?: AbortSignal, timeoutMs = 30000): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('Request cancelled.')); return; }
    const socket = connect(join(stateDirectory(), 'engine.sock'));
    let text = '';
    let completed = false;
    const finish = (error?: Error, value?: T) => {
      if (completed) return;
      completed = true;
      signal?.removeEventListener('abort', abort);
      socket.destroy();
      error ? reject(error) : resolve(value as T);
    };
    const abort = () => finish(new Error('Request cancelled.'));
    signal?.addEventListener('abort', abort, { once: true });
    socket.setTimeout(timeoutMs, () => finish(new Error('Bundled engine request timed out.')));
    socket.on('connect', () => socket.write(JSON.stringify({ method, args }) + '\n'));
    socket.on('data', chunk => {
      text += chunk.toString();
      if (text.length > 32 * 1024 * 1024) { finish(new Error('Engine response too large.')); return; }
      if (!text.includes('\n')) return;
      try { const response = JSON.parse(text.slice(0, text.indexOf('\n'))); finish(response.ok ? undefined : new Error(response.error), response.value); }
      catch { finish(new Error('Invalid engine response.')); }
    });
    socket.on('error', error => finish(error));
    socket.on('end', () => { if (!completed) finish(new Error('Bundled engine disconnected.')); });
  });
}
let starting: Promise<void> | undefined;
export async function ensureEngine() {
  try { await rpc('ping', {}, undefined, 500); return; } catch { /* Spawn our own bundled engine. */ }
  if (!starting) starting = (async () => {
    await mkdir(stateDirectory(), { recursive: true, mode: 0o700 });
    const local = fileURLToPath(new URL('./daemon.js', import.meta.url));
    const entry = existsSync(local) ? local : resolve(dirname(fileURLToPath(import.meta.url)), '../dist/daemon.js');
    if (!existsSync(entry)) throw new Error('Run npm run build to compile the bundled engine.');
    const launch = async () => {
      const log = await open(join(stateDirectory(), 'engine.log'), 'a', 0o600);
      try {
        const child = spawn(process.execPath, [entry], { detached: true, stdio: ['ignore', log.fd, log.fd], env: process.env });
        child.on('error', () => {}); child.unref();
      } finally { await log.close(); }
    };
    for (let attempt = 0; attempt < 100; attempt++) {
      // Another invocation may be starting or stopping the same engine. Lock ownership
      // is checked by each child; retry spawning if the previous owner has just exited.
      if (attempt % 10 === 0) await launch();
      await delay(100);
      try { await rpc('ping', {}, undefined, 500); return; } catch { /* Startup is still in progress. */ }
    }
    throw new Error(`Cannot start the bundled engine. See ${join(stateDirectory(), 'engine.log')}.`);
  })().finally(() => { starting = undefined; });
  await starting;
}
export class EmbeddedEngine {
  constructor(readonly config: Config) {}
  private async call<T>(method: string, args = {}, signal?: AbortSignal): Promise<T> {
    await ensureEngine();
    return rpc<T>(method, args, signal, Math.max(this.config.timeoutMs, 30000));
  }
  async version() { return (await this.call<{ version: string }>('ping')).version; }
  torrents(signal?: AbortSignal) { return this.call<Torrent[]>('torrents', {}, signal); }
  files(hash: string, signal?: AbortSignal) { return this.call<TorrentFile[]>('files', { hash }, signal); }
  async pause(hash: string) { await this.call('pause', { hash }); }
  async resume(hash: string) { await this.call('resume', { hash }); }
  async remove(hash: string) { await this.call('remove', { hash }); }
  async limits(hash: string, download: number, upload: number, ratio: number) { await this.call('limits', { hash, download, upload, ratio }); }
  async startSelected(staged: StagedTorrent, selected: number[]) { await this.call('select', { hash: staged.torrent.hash, selected, config: this.config }); }
  async stage(input: string, directory: string, signal?: AbortSignal): Promise<StagedTorrent> {
    input = input.trim();
    if (!/^(magnet:|https?:\/\/)/i.test(input)) input = resolve(input);
    const hash = await this.call<string>('stage', { input, directory: resolve(directory), config: this.config }, signal);
    const until = Date.now() + Math.max(60000, this.config.timeoutMs);
    while (Date.now() < until) {
      const torrent = (await this.torrents(signal)).find(t => t.hash === hash);
      if (!torrent) throw new Error('Staged task was removed.');
      if (torrent.state === 'error') throw new Error(await this.call<string>('error', { hash }));
      const files = await this.files(hash, signal);
      if (files.length) return { torrent, files, tag: `${stagePrefix}${hash}` };
      await delay(250, undefined, { signal }).catch(() => { throw new Error('Metadata request cancelled. The task remains in Downloads.'); });
    }
    throw new Error('Metadata is still loading. Open Downloads later to choose files.');
  }
}
