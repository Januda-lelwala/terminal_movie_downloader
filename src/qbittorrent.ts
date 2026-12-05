import { randomUUID } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { request, serviceError } from './http.js';
import { torrentInput } from './torrent-input.js';
import type { Config, StagedTorrent, Torrent, TorrentFile } from './types.js';

export const stagePrefix = 'terminal-torrent-staging-';
export const isStaged = (t: Torrent) => t.tags?.split(',').some(tag => tag.trim().startsWith(stagePrefix));
export const isStopped = (t: Torrent) => /^(paused|stopped)/i.test(t.state);
export const isLocalEngine = (url: string) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);

export class QBittorrent {
  private cookie = '';
  private loginTask?: Promise<void>;
  private major = 0;
  constructor(readonly config: Config) {}

  private async login(): Promise<void> {
    if (!this.loginTask) {
      this.loginTask = (async () => {
        const response = await request(`${this.config.qbUrl}/api/v2/auth/login`, {
          method: 'POST', headers: { Referer: `${this.config.qbUrl}/` },
          body: new URLSearchParams({ username: this.config.qbUsername, password: this.config.qbPassword }),
        }, this.config.timeoutMs);
        if (!response.ok) throw serviceError('qBittorrent', response.status);
        if ((await response.text()).trim() !== 'Ok.') throw new Error('qBittorrent authentication failed. Check the username and password in settings.');
        this.cookie = response.headers.get('set-cookie')?.match(/(?:SID|QBT_SID_[0-9]+)=[^;,\s]+/)?.[0] || '';
      })().catch(error => { this.loginTask = undefined; throw error; });
    }
    await this.loginTask;
  }

  async api(path: string, body?: URLSearchParams | FormData, signal?: AbortSignal, retry = true): Promise<string> {
    await this.login();
    const response = await request(`${this.config.qbUrl}/api/v2/${path}`, {
      method: body ? 'POST' : 'GET', headers: { Cookie: this.cookie, Referer: `${this.config.qbUrl}/` }, body,
    }, this.config.timeoutMs, signal);
    if ((response.status === 401 || response.status === 403) && retry) {
      this.loginTask = undefined;
      this.cookie = '';
      return this.api(path, body, signal, false);
    }
    if (!response.ok) throw serviceError('qBittorrent', response.status);
    return response.text();
  }

  async version(): Promise<string> {
    const version = await this.api('app/version');
    this.major = Number(version.replace(/^v/, '').split('.')[0]);
    if (!Number.isFinite(this.major) || this.major < 4 || (this.major === 4 && Number(version.split('.')[1]) < 6)) throw new Error('qBittorrent 4.6 or newer is required for metadata-only staging.');
    return version;
  }
  async torrents(signal?: AbortSignal): Promise<Torrent[]> {
    return JSON.parse(await this.api('torrents/info', undefined, signal));
  }
  async files(hash: string, signal?: AbortSignal): Promise<TorrentFile[]> {
    return JSON.parse(await this.api(`torrents/files?hash=${encodeURIComponent(hash)}`, undefined, signal));
  }
  async pause(hash: string): Promise<void> {
    if (!this.major) await this.version();
    await this.api(`torrents/${this.major >= 5 ? 'stop' : 'pause'}`, new URLSearchParams({ hashes: hash }));
  }
  async resume(hash: string): Promise<void> {
    if (!this.major) await this.version();
    await this.api(`torrents/${this.major >= 5 ? 'start' : 'resume'}`, new URLSearchParams({ hashes: hash }));
  }
  async remove(hash: string): Promise<void> {
    // Removing a task never deletes downloaded user files.
    await this.api('torrents/delete', new URLSearchParams({ hashes: hash, deleteFiles: 'false' }));
  }
  async limits(hash: string, download: number, upload: number, ratio: number): Promise<void> {
    if (![download, upload].every(n => Number.isSafeInteger(n) && n >= 0) || !Number.isFinite(ratio) || (ratio < 0 && ![-1, -2].includes(ratio))) throw new Error('Invalid speed limits or seed ratio.');
    await this.api('torrents/setDownloadLimit', new URLSearchParams({ hashes: hash, limit: String(download) }));
    await this.api('torrents/setUploadLimit', new URLSearchParams({ hashes: hash, limit: String(upload) }));
    await this.api('torrents/setShareLimits', new URLSearchParams({ hashes: hash, ratioLimit: String(ratio), seedingTimeLimit: '-2', inactiveSeedingTimeLimit: '-2' }));
  }

  async stage(input: string, directory: string, signal?: AbortSignal, onAdded?: (torrent: Torrent) => void | Promise<void>): Promise<StagedTorrent> {
    await this.version();
    if (!directory.trim()) throw new Error('Choose a destination directory.');
    if (isLocalEngine(this.config.qbUrl)) {
      directory = resolve(directory);
      const { mkdir, access } = await import('node:fs/promises');
      const { constants } = await import('node:fs');
      await mkdir(directory, { recursive: true });
      await access(directory, constants.W_OK);
    } else if (!isAbsolute(directory) && !/^[a-z]:[\\/]/i.test(directory)) {
      throw new Error('A remote qBittorrent destination must be an absolute path on that server.');
    }
    const parsed = await torrentInput(input, this.config.timeoutMs, signal);
    if ((await this.torrents(signal)).some(t => t.hash.toLowerCase() === parsed.hash)) throw new Error('This torrent already exists in qBittorrent. Open Downloads to manage it.');
    const tag = `${stagePrefix}${randomUUID()}`;
    const form = new FormData();
    if (parsed.magnet) form.set('urls', parsed.magnet);
    else form.set('torrents', new Blob([new Uint8Array(parsed.data!)]), parsed.name);
    form.set('savepath', directory);
    form.set('tags', tag);
    form.set('autoTMM', 'false');
    form.set('stopCondition', 'MetadataReceived');
    form.set(this.major >= 5 ? 'stopped' : 'paused', parsed.data ? 'true' : 'false');
    form.set('dlLimit', String(this.config.downloadLimit));
    form.set('upLimit', String(this.config.uploadLimit));
    const result = await this.api('torrents/add', form, signal);
    if (result.trim() !== 'Ok.') throw new Error('qBittorrent could not add the torrent. Check the download link or file.');
    const until = Date.now() + Math.max(this.config.timeoutMs, 60000);
    let reported = false;
    while (Date.now() < until) {
      if (signal?.aborted) throw new Error('Metadata loading cancelled. Check Downloads for the staged task.');
      const torrent = (await this.torrents(signal)).find(t => t.tags?.split(',').map(s => s.trim()).includes(tag));
      if (torrent) {
        if (!reported) { reported = true; await onAdded?.(torrent); }
        if (torrent.state === 'error' || torrent.state === 'missingFiles') throw new Error('qBittorrent reported a destination or disk error. Check Downloads and directory permissions.');
        const files = await this.files(torrent.hash, signal);
        if (files.length && !/metaDL/i.test(torrent.state)) {
          await this.pause(torrent.hash);
          // A pause request is asynchronous while hash checking is in progress.
          // Return a current stopped snapshot, not the earlier checking state.
          while (Date.now() < until) {
            const current = (await this.torrents(signal)).find(t => t.hash === torrent.hash);
            if (current && isStopped(current)) return { torrent: current, files: await this.files(current.hash, signal), tag };
            await delay(100, undefined, { signal });
          }
          throw new Error('Waiting for qBittorrent to pause. The staged task remains in Downloads.');
        }
      }
      await delay(500, undefined, { signal }).catch(() => { throw new Error('Metadata loading cancelled. Check Downloads for the staged task.'); });
    }
    throw new Error(reported ? 'Metadata is not available yet. The staged task remains in Downloads; open it later to choose files.' : 'Torrent was not added, or already exists. Check Downloads before trying again.');
  }

  async startSelected(staged: StagedTorrent, selected: number[]): Promise<void> {
    const files = await this.files(staged.torrent.hash);
    if (!selected.length || selected.some(id => !files.some(f => f.index === id))) throw new Error('Select at least one valid file.');
    await this.pause(staged.torrent.hash);
    const unwanted = files.filter(f => !selected.includes(f.index)).map(f => f.index);
    if (unwanted.length) await this.api('torrents/filePrio', new URLSearchParams({ hash: staged.torrent.hash, id: unwanted.join('|'), priority: '0' }));
    await this.api('torrents/filePrio', new URLSearchParams({ hash: staged.torrent.hash, id: selected.join('|'), priority: '1' }));
    await this.limits(staged.torrent.hash, this.config.downloadLimit, this.config.uploadLimit, this.config.seedRatio);
    // qBittorrent clears its one-shot metadata stop condition when it pauses.
    await this.resume(staged.torrent.hash);
    if (staged.tag) await this.api('torrents/removeTags', new URLSearchParams({ hashes: staged.torrent.hash, tags: staged.tag }));
  }
}
