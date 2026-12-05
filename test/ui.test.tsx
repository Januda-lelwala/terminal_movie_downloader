import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render, cleanup } from 'ink-testing-library';
import { App } from '../src/ui.js';
import { defaults } from '../src/config.js';
import type { QBittorrent } from '../src/qbittorrent.js';
import type { SearchResult, StagedTorrent } from '../src/types.js';
import { tick, until } from './helpers.js';

const result: SearchResult = { id: 'one', title: 'Open video 1080p', size: 123456, seeds: 42, peers: 10, source: 'Example', sourceId: 'example', url: 'magnet:?xt=urn:btih:' + 'a'.repeat(40) };
const staged: StagedTorrent = {
  tag: 'terminal-torrent-staging-test',
  torrent: { hash: 'a'.repeat(40), name: 'Open video', progress: 0.2, dlspeed: 512, upspeed: 0, eta: 300, state: 'pausedDL', size: 123456, save_path: '/tmp/videos', tags: 'terminal-torrent-staging-test', num_seeds: 42, num_leechs: 3 },
  files: [{ index: 0, name: 'video.mp4', size: 1000, progress: 0, priority: 1 }, { index: 1, name: 'readme.txt', size: 100, progress: 0, priority: 1 }],
};

test('Ink: search → details → directory → select files → start → downloads', async t => {
  t.after(cleanup);
  let received: number[] = [];
  let destination = '';
  let paused = false;
  const engine = {
    stage: async (_url: string, directory: string) => { destination = directory; return staged; },
    startSelected: async (_value: StagedTorrent, selected: number[]) => { received = selected; },
    torrents: async () => [staged.torrent],
    pause: async () => { paused = true; },
  } as unknown as QBittorrent;
  const provider = { sources: async () => [], search: async () => ({ results: [result], warnings: [] }) };
  const app = render(<App config={defaults} provider={provider} engine={engine} directory="/tmp/videos" mouse />);
  await until(() => app.lastFrame()?.includes('Search:') || false);
  await tick(100);
  app.stdin.write('open video');
  await tick(); app.stdin.write('\r');
  await until(() => app.lastFrame()?.includes('RESULTS') || false);
  assert.match(app.lastFrame()!, /42 seeds/);
  app.stdin.write('\r');
  await until(() => app.lastFrame()?.includes('DETAILS') || false);
  await tick(100);
  app.stdin.write('d');
  await tick();
  assert.match(app.lastFrame()!, /Destination directory:/);
  app.stdin.write('\x1b');
  await tick(); app.stdin.write('\r');
  await until(() => app.lastFrame()?.includes('FILES') || false);
  await tick(100);
  assert.match(app.lastFrame()!, /1\/2 selected/);
  assert.equal(destination, '/tmp/videos');
  // A click on the second file toggles it, and Space toggles it back off.
  app.stdin.write('\x1b[<0;10;8M');
  await tick(100);
  assert.match(app.lastFrame()!, /2\/2 selected/);
  app.stdin.write(' ');
  await tick(100);
  assert.match(app.lastFrame()!, /1\/2 selected/);
  app.stdin.write('\r');
  await until(() => app.lastFrame()?.includes('DOWNLOADS') || false);
  assert.deepEqual(received, [0]);
  await until(() => app.lastFrame()?.includes('20.0%') || false);
  await tick(100);
  app.stdin.write('p');
  await until(() => paused);
  app.unmount();
});

test('Ink settings mask credentials and adapt to a narrow terminal', async t => {
  t.after(cleanup);
  const app = render(<App config={{ ...defaults, jackettApiKey: 'dont-print-me', qbPassword: 'also-secret' }} setup />);
  await tick();
  assert(!app.lastFrame()!.includes('dont-print-me'));
  assert(!app.lastFrame()!.includes('also-secret'));
  Object.defineProperty(app.stdout, 'columns', { value: 45 });
  Object.defineProperty(app.stdout, 'rows', { value: 18 });
  app.stdout.emit('resize');
  await tick();
  app.stdin.write('\x1b[B');
  await tick(); app.stdin.write('\r');
  await tick();
  assert(!app.lastFrame()!.includes('dont-print-me'));
  app.stdin.write('\x1b');
  await tick();
  assert.match(app.lastFrame()!, /SETTINGS/);
  app.unmount();
});

test('Ink mouse mode opens a clicked search result', async t => {
  t.after(cleanup);
  const provider = { sources: async () => [], search: async () => ({ results: [result], warnings: [] }) };
  const app = render(<App config={defaults} provider={provider} initialQuery="video" mouse />);
  await until(() => app.lastFrame()?.includes('RESULTS') || false);
  await tick(100);
  app.stdin.write('\x1b[<0;10;6M');
  await until(() => app.lastFrame()?.includes('DETAILS') || false);
  assert.match(app.lastFrame()!, /Open video 1080p/);
  app.unmount();
});

test('Ink results support paging and title filters', async t => {
  t.after(cleanup);
  const results = Array.from({ length: 20 }, (_, i) => ({ ...result, id: String(i), title: `Video ${String(i).padStart(2, '0')}`, seeds: 100 - i }));
  const provider = { sources: async () => [], search: async () => ({ results, warnings: [] }) };
  const app = render(<App config={defaults} provider={provider} initialQuery="video" />);
  await until(() => app.lastFrame()?.includes('RESULTS') || false);
  await tick(100);
  Object.defineProperty(app.stdout, 'rows', { value: 18 });
  app.stdout.emit('resize');
  await tick(100);
  app.stdin.write(']');
  await tick(100);
  assert.match(app.lastFrame()!, /Video 04/);
  assert(!app.lastFrame()!.includes('Video 00'));
  app.stdin.write('f');
  await tick(100);
  app.stdin.write('19');
  await tick(100);
  app.stdin.write('\r');
  await until(() => app.lastFrame()?.includes('1 results') || false);
  assert.match(app.lastFrame()!, /Video 19/);
  app.unmount();
});
