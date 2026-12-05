import WebTorrent, { type Torrent as LiveTorrent } from 'webtorrent';
import FSChunkStore from 'fs-chunk-store';
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { torrentInput } from './torrent-input.js';
import { safeText } from './http.js';
import type { Config, Torrent, TorrentFile } from './types.js';

export interface RecordState {
  hash: string; input: string; metadata?: string; directory: string;
  selected: number[] | null; desired: 'staged' | 'running' | 'paused';
  downloadLimit: number; uploadLimit: number; seedRatio: number;
  uploaded: number; name: string; files: TorrentFile[]; error?: string;
}
interface Runtime { client: WebTorrent; torrent: LiveTorrent; uploadedBefore: number; stopping?: Promise<void> }
export const stagePrefix = 'terminal-torrent-staging-';
export const isStaged = (t: Torrent) => t.tags.startsWith(stagePrefix);
export const isStopped = (t: Torrent) => t.state.startsWith('paused');

// Store boundary pieces for unselected files in the app cache, never beside the chosen videos.
class SelectedStore extends FSChunkStore {
  constructor(pieceLength: number, options: any) {
    const selected: number[] = options.selectedFiles || [];
    const files = options.files.map((file: any, i: number) => {
      const path = resolve(options.path, file.path);
      const root = resolve(options.path);
      if (!path.startsWith(`${root}${sep}`)) throw new Error('Torrent filename escapes the destination directory.');
      return { path: selected.includes(i) ? path : join(options.cacheDirectory, String(i)), length: file.length, offset: file.offset };
    });
    super(pieceLength, { ...options, path: undefined, files });
  }
}

export class RuntimeEngine {
  records = new Map<string, RecordState>();
  private running = new Map<string, Runtime>();
  private writes: Promise<void> = Promise.resolve();
  private mutations: Promise<unknown> = Promise.resolve();
  private closing = false;
  constructor(readonly directory: string) {}
  async initialize() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    let saved: RecordState[] = [];
    try { saved = JSON.parse(await readFile(join(this.directory, 'tasks.json'), 'utf8')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Cannot read download state. Check tasks.json; it has not been overwritten.'); }
    if (!Array.isArray(saved)) throw new Error('Invalid download state.');
    for (const entry of saved) {
      if (!/^[a-f0-9]{40}$/i.test(entry.hash) || !Array.isArray(entry.files) || !['running', 'staged', 'paused'].includes(entry.desired)) throw new Error('Invalid saved torrent task.');
      this.records.set(entry.hash, entry);
      if (entry.desired === 'running' || (entry.desired === 'staged' && (!entry.metadata || !entry.files.length))) this.start(entry);
    }
  }
  async save() {
    const text = JSON.stringify([...this.records.values()], null, 2);
    this.writes = this.writes.catch(() => {}).then(async () => {
      const path = join(this.directory, 'tasks.json');
      await writeFile(`${path}.tmp`, text, { mode: 0o600 });
      await rename(`${path}.tmp`, path);
    });
    await this.writes;
  }
  private get(hash: string) {
    const record = this.records.get(hash.toLowerCase());
    if (!record) throw new Error('Torrent not found.');
    return record;
  }
  private snapshot(record: RecordState) {
    const runtime = this.running.get(record.hash);
    const t = runtime?.torrent;
    if (t?.ready && !runtime?.client.destroyed) {
      record.name = safeText(t.name);
      record.files = t.files.map((f, i) => ({ index: i, name: safeText(f.path), size: f.length, progress: f.progress, priority: record.selected?.includes(i) ? 1 : 0 }));
      record.uploaded = (runtime?.uploadedBefore || 0) + t.uploaded;
    }
    const selected = record.files.filter(f => record.selected?.includes(f.index));
    const size = selected.reduce((n, f) => n + f.size, 0) || record.files.reduce((n, f) => n + f.size, 0);
    const done = selected.reduce((n, f) => n + f.size * f.progress, 0);
    const progress = size ? done / size : 0;
    const speed = t?.downloadSpeed || 0;
    return {
      hash: record.hash, name: record.name, progress,
      state: record.error ? 'error' : record.desired === 'paused' ? 'pausedDL' : record.desired === 'staged' ? (record.metadata ? 'pausedDL' : 'metaDL') : progress >= 1 ? 'seeding' : 'downloading',
      dlspeed: speed, upspeed: t?.uploadSpeed || 0, eta: speed ? (size - done) / speed : 8640000,
      num_seeds: t?.wires.filter(w => w.peerPieces?.have === t.pieces.length).length || 0,
      num_leechs: t?.numPeers || 0, size, save_path: record.directory,
      tags: record.selected === null ? `${stagePrefix}${record.hash}` : '',
    } satisfies Torrent;
  }
  torrents() { return [...this.records.values()].map(r => this.snapshot(r)); }
  files(hash: string) { const r = this.get(hash); this.snapshot(r); return r.files; }
  error(hash: string) { return this.get(hash).error; }
  private start(record: RecordState) {
    if (this.running.has(record.hash) || this.closing) return;
    record.error = undefined;
    const offline = process.env.TORRENT_TEST_OFFLINE === '1';
    const client = new WebTorrent({ dht: !offline, tracker: offline ? false : { wrtc: false }, lsd: !offline, utp: false, natUpnp: false, natPmp: false, downloadLimit: record.downloadLimit || -1, uploadLimit: record.uploadLimit || -1 });
    const input = record.metadata ? Buffer.from(record.metadata, 'base64') : record.input;
    const torrent = client.add(input, { path: record.directory, store: SelectedStore, storeCacheSlots: 0, storeOpts: { selectedFiles: record.selected || [], cacheDirectory: join(this.directory, 'pieces', record.hash) } } as any);
    const runtime: Runtime = { client, torrent, uploadedBefore: record.uploaded };
    this.running.set(record.hash, runtime);
    const fail = (error: Error | string) => {
      record.error = safeText(typeof error === 'string' ? error : error.message);
      void this.stopRuntime(record).then(() => this.save()).catch(e => console.error(e));
    };
    client.on('error', fail);
    torrent.on('error', fail);
    torrent.on('warning', () => {});
    torrent.on('metadata', () => {
      // Metadata fires synchronously before piece requests start. Remove the default full selection.
      if (torrent.pieces.length) (torrent.deselect as (start: number, end: number, priority: number) => void)(0, torrent.pieces.length - 1, 0);
      record.metadata = Buffer.from(torrent.torrentFile).toString('base64');
      void this.save().catch(fail);
    });
    torrent.on('ready', () => {
      this.snapshot(record);
      if (record.desired === 'staged') {
        void this.stopRuntime(record).then(() => this.save()).catch(fail);
      } else if (record.desired === 'running') {
        for (const i of record.selected || []) torrent.files[i]?.select();
      }
    });
  }
  private async stopRuntime(record: RecordState) {
    const runtime = this.running.get(record.hash);
    if (!runtime) return;
    if (runtime.stopping) return runtime.stopping;
    this.snapshot(record);
    runtime.stopping = new Promise<void>((resolve, reject) => {
      if (runtime.client.destroyed) { resolve(); return; }
      runtime.client.destroy(error => error ? reject(error) : resolve());
    }).finally(() => { if (this.running.get(record.hash) === runtime) this.running.delete(record.hash); });
    await runtime.stopping;
  }
  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutations.catch(() => {}).then(fn);
    this.mutations = next;
    return next;
  }
  async stage(input: string, destination: string, config: Config) {
    if (!destination.trim()) throw new Error('Choose a destination directory.');
    const directory = resolve(destination);
    await mkdir(directory, { recursive: true });
    await access(directory, constants.W_OK);
    const parsed = await torrentInput(input, config.timeoutMs);
    return this.serialize(async () => {
      if (this.records.has(parsed.hash)) throw new Error('This torrent already exists. Open Downloads to manage it.');
      const record: RecordState = { hash: parsed.hash, input: parsed.magnet || '', metadata: parsed.data ? Buffer.from(parsed.data).toString('base64') : undefined, directory, selected: null, desired: 'staged', downloadLimit: config.downloadLimit, uploadLimit: config.uploadLimit, seedRatio: config.seedRatio, uploaded: 0, name: parsed.hash, files: [] };
      this.records.set(record.hash, record);
      await this.save();
      this.start(record);
      return record.hash;
    });
  }
  async select(hash: string, selected: number[], config: Config) {
    return this.serialize(async () => {
      const record = this.get(hash);
      if (!record.metadata || !record.files.length) throw new Error('Metadata is still loading.');
      if (!Array.isArray(selected) || !selected.length || selected.some(i => !Number.isInteger(i) || !record.files.some(f => f.index === i))) throw new Error('Select at least one valid file.');
      await this.stopRuntime(record);
      record.selected = [...new Set(selected)];
      record.desired = 'running';
      record.downloadLimit = config.downloadLimit; record.uploadLimit = config.uploadLimit; record.seedRatio = config.seedRatio;
      record.files.forEach(f => f.priority = selected.includes(f.index) ? 1 : 0);
      await this.save();
      this.start(record);
    });
  }
  async pause(hash: string) {
    return this.serialize(async () => { const r = this.get(hash); r.desired = 'paused'; await this.stopRuntime(r); await this.save(); });
  }
  async resume(hash: string) {
    return this.serialize(async () => {
      const r = this.get(hash);
      if (r.selected === null) {
        if (r.metadata && r.files.length) throw new Error('Choose files before resuming this staged task.');
        r.desired = 'staged';
      } else r.desired = 'running';
      this.start(r); await this.save();
    });
  }
  async remove(hash: string) {
    return this.serialize(async () => { const r = this.get(hash); await this.stopRuntime(r); this.records.delete(r.hash); await this.save(); });
  }
  async limits(hash: string, download: number, upload: number, ratio: number) {
    if (![download, upload].every(n => Number.isSafeInteger(n) && n >= 0) || !Number.isFinite(ratio) || (ratio < 0 && ![-1, -2].includes(ratio))) throw new Error('Invalid speed limits or seed ratio.');
    const r = this.get(hash); r.downloadLimit = download; r.uploadLimit = upload; r.seedRatio = ratio;
    this.running.get(hash)?.client.throttleDownload(download || -1);
    this.running.get(hash)?.client.throttleUpload(upload || -1);
    await this.save();
  }
  async tick() {
    for (const r of this.records.values()) {
      const snapshot = this.snapshot(r);
      const ratio = r.seedRatio === -2 ? 1 : r.seedRatio;
      if (r.desired === 'running' && snapshot.progress >= 1 && ratio >= 0 && r.uploaded / Math.max(1, snapshot.size) >= ratio) {
        await this.pause(r.hash);
      }
    }
  }
  active() { return this.running.size > 0; }
  async close() {
    this.closing = true;
    await this.mutations.catch(() => {});
    await Promise.all([...this.records.values()].map(r => this.stopRuntime(r)));
    await this.save();
  }
  addPeer(hash: string, peer: string) { const t = this.running.get(hash)?.torrent; if (!t) throw new Error('Task is not active.'); t.addPeer(peer); }
}
