#!/usr/bin/env node
import React from 'react';
import { render } from 'ink';
import { Command, InvalidArgumentError } from 'commander';
import { configPath, loadConfig } from './config.js';
import { doctor } from './doctor.js';
import { safeText } from './http.js';
import { filterResults, DirectSearch } from './search.js';
import { isStaged, EmbeddedEngine, rpc } from './engine.js';
import { App } from './ui.js';
import type { Config, Sort } from './types.js';

const program = new Command();
const integer = (text: string) => {
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) throw new InvalidArgumentError('Must be a nonnegative integer.');
  return Number(text);
};
program.name('torrdown').description('Search torrents and manage background downloads in your terminal.').version('0.2.0')
  .option('-d, --dir <directory>', 'destination directory (default: launch directory or configured default)')
  .option('--mouse', 'enable click selection in SGR mouse terminals (uses alternate screen)');

async function ui(config: Config, options: { initialScreen?: 'search' | 'downloads'; initialQuery?: string; setup?: boolean; directory?: string; initialSort?: Sort; initialMinSeeds?: number; initialFilter?: string } = {}) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('The interactive UI requires a terminal. Use search --json, downloads --json, or doctor in scripts.');
  const mouse = Boolean(program.opts().mouse);
  if (mouse && process.env.TERM === 'dumb') throw new Error('--mouse requires a terminal with SGR mouse support.');
  if (mouse) process.stdout.write('\x1b[?1049h\x1b[H');
  try {
    const app = render(<App config={config} {...options} mouse={mouse} />);
    try { await app.waitUntilExit(); } finally { app.unmount(); }
  } finally { if (mouse) process.stdout.write('\x1b[?1000l\x1b[?1006l\x1b[?1049l'); }
}

program.action(async () => {
  const config = await loadConfig();
  await ui(config, { directory: program.opts().dir });
});

program.command('search <query...>').description('Search built-in torrent sources; opens the UI when attached to a terminal.')
  .option('--json', 'print JSON without opening the UI')
  .option('--source <ids>', 'comma-separated provider IDs')
  .option('--sort <field>', 'seeds, size, or title', 'seeds')
  .option('--min-seeds <number>', 'minimum seeders', integer, 0)
  .option('--filter <text>', 'filter titles', '')
  .option('--page <number>', 'JSON result page (starts at 1)', integer, 1)
  .option('--limit <number>', 'JSON results per page', integer, 25)
  .action(async (words: string[], options, command: Command) => {
    const config = await loadConfig();
    if (options.source !== undefined) config.sources = options.source.split(',').map((s: string) => s.trim()).filter(Boolean);
    if (!['seeds', 'size', 'title'].includes(options.sort)) throw new Error('--sort must be seeds, size, or title.');
    const query = words.join(' ');
    if (!options.json && process.stdin.isTTY && process.stdout.isTTY) {
      await ui(config, { initialQuery: query, directory: command.optsWithGlobals().dir, initialSort: options.sort, initialMinSeeds: options.minSeeds, initialFilter: options.filter });
      return;
    }
    if (options.page < 1 || options.limit < 1) throw new Error('--page and --limit must be at least 1.');
    const response = await new DirectSearch(config).search(query);
    const results = filterResults(response.results, options.sort as Sort, options.minSeeds, options.filter);
    console.log(JSON.stringify({ ...response, results: results.slice((options.page - 1) * options.limit, options.page * options.limit), total: results.length, page: options.page }, null, 2));
    if (!results.length && response.warnings.length) process.exitCode = 1;
  });

program.command('downloads').description('View and manage built-in downloads.')
  .option('--json', 'print JSON without opening the UI')
  .action(async (options) => {
    const config = await loadConfig();
    if (!options.json && process.stdin.isTTY && process.stdout.isTTY) { await ui(config, { initialScreen: 'downloads', directory: program.opts().dir }); return; }
    const torrents = await new EmbeddedEngine(config).torrents();
    console.log(JSON.stringify(torrents, null, 2));
  });

program.command('add <input>').description('Add a magnet, torrent URL, or local torrent file; stage for file selection by default.')
  .option('--all', 'download all files after fetching metadata')
  .option('--files <indices>', 'download only these file indices (comma-separated)')
  .action(async (input: string, options, command: Command) => {
    if (options.all && options.files !== undefined) throw new Error('Choose either --all or --files.');
    let indices: number[] | undefined;
    if (options.files !== undefined) {
      if (!/^\d+(,\d+)*$/.test(options.files)) throw new Error('--files must contain comma-separated file indices.');
      indices = [...new Set<number>(options.files.split(',').map(Number))];
    }
    const config = await loadConfig();
    const engine = new EmbeddedEngine(config);
    const directory = command.optsWithGlobals().dir || config.defaultDirectory || process.cwd();
    const staged = await engine.stage(input, directory);
    if (options.all || indices) {
      await engine.startSelected(staged, indices || staged.files.map(f => f.index));
      console.log(`Started ${safeText(staged.torrent.name)} → ${safeText(staged.torrent.save_path)}`);
    } else {
      console.log(JSON.stringify({ hash: staged.torrent.hash, directory: staged.torrent.save_path, files: staged.files, message: 'Staged and paused. Open torrdown downloads, select this task, and press Enter to choose files.' }, null, 2));
    }
  });

for (const action of ['pause', 'resume', 'remove'] as const) {
  program.command(`${action} <hash>`).description(`${action} a torrent by its full hash${action === 'remove' ? ' (keeps downloaded files)' : ''}.`).action(async (hash: string) => {
    if (!/^[a-f0-9]{40,64}$/i.test(hash)) throw new Error('Pass a full torrent hash from torrdown downloads --json.');
    const engine = new EmbeddedEngine(await loadConfig());
    if (action === 'resume') {
      const torrent = (await engine.torrents()).find(t => t.hash.toLowerCase() === hash.toLowerCase());
      if (!torrent) throw new Error('Torrent not found.');
      if (isStaged(torrent)) throw new Error('Choose files first: open torrdown downloads and press Enter on this staged task.');
    }
    await engine[action](hash);
    console.log(action === 'remove' ? 'Task removed. Downloaded files were kept.' : `${action === 'pause' ? 'Paused' : 'Resumed'} ${hash}.`);
  });
}

program.command('sources').description('List built-in search providers.').action(async () => {
  const sources = await new DirectSearch(await loadConfig()).sources();
  for (const source of sources) console.log(`${source.id}\t${source.name}`);
  if (!sources.length) console.log('No built-in providers available.');
});
program.command('doctor').description('Check the bundled engine and direct search providers.').action(async () => {
  const reports = await doctor(await loadConfig());
  for (const r of reports) console.log(`${r.ok ? 'OK' : 'FAIL'} ${r.service}: ${safeText(r.message)}`);
  if (reports.some(r => !r.ok)) process.exitCode = 1;
});
program.command('setup').description('Edit optional preferences, destinations, and limits.').action(async () => ui(await loadConfig(), { setup: true }));
program.command('config').description('Show the config path and effective preferences.').action(async () => {
  const config = await loadConfig();
  console.log(JSON.stringify({ path: configPath(), ...config }, null, 2));
});

program.command('engine <action>').description('Bundled engine status or stop (no separate installation needed).').action(async (action: string) => {
  if (action === 'status') { try { console.log(JSON.stringify(await rpc('ping'), null, 2)); } catch { console.log('Bundled engine is stopped. It starts automatically when needed.'); } }
  else if (action === 'stop') { try { await rpc('stop'); console.log('Bundled engine stopped. Saved tasks will restore on next use.'); } catch (e) { if (['ENOENT', 'ECONNREFUSED'].includes((e as NodeJS.ErrnoException).code || '')) console.log('Bundled engine is already stopped.'); else throw e; } }
  else throw new Error('Use engine status or engine stop.');
});

program.addHelpText('after', '\nReady to use: torrdown search \"big buck bunny\"\nDownloads continue in the bundled engine when this terminal closes.\n');
try { await program.parseAsync(); }
catch (error) { console.error(`Error: ${safeText((error as Error).message)}`); process.exitCode = 1; }
