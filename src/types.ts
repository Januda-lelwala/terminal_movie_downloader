export interface Config {
  jackettUrl: string;
  jackettApiKey: string;
  qbUrl: string;
  qbUsername: string;
  qbPassword: string;
  defaultDirectory: string;
  sources: string[];
  timeoutMs: number;
  downloadLimit: number;
  uploadLimit: number;
  seedRatio: number;
}

export interface Source { id: string; name: string }
export interface SearchResult {
  id: string;
  title: string;
  size: number;
  seeds: number;
  peers: number;
  source: string;
  sourceId: string;
  url: string;
  infoHash?: string;
}
export interface SearchResponse { results: SearchResult[]; warnings: string[] }
export interface SearchProvider {
  sources(signal?: AbortSignal): Promise<Source[]>;
  search(query: string, sources?: string[], signal?: AbortSignal): Promise<SearchResponse>;
}
export type Sort = 'seeds' | 'size' | 'title';

export interface Torrent {
  hash: string;
  name: string;
  progress: number;
  state: string;
  dlspeed: number;
  upspeed: number;
  eta: number;
  num_seeds: number;
  num_leechs: number;
  size: number;
  save_path: string;
  tags: string;
}
export interface TorrentFile { index: number; name: string; size: number; progress: number; priority: number }
export interface StagedTorrent { torrent: Torrent; files: TorrentFile[]; tag: string }
