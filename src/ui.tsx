import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useApp, useInput, useStdout } from 'ink';
import TextInput from 'ink-text-input';
import { configPath, saveConfig, validateConfig } from './config.js';
import { doctor } from './doctor.js';
import { bytes, eta } from './format.js';
import { safeText } from './http.js';
import { filterResults, Jackett } from './search.js';
import { isLocalEngine, isStaged, isStopped, QBittorrent, stagePrefix } from './qbittorrent.js';
import type { Config, SearchProvider, SearchResult, Sort, StagedTorrent, Torrent } from './types.js';

type Screen = 'search' | 'results' | 'details' | 'files' | 'downloads' | 'settings';
interface Prompt { label: string; value: string; secret?: boolean; submit: (value: string) => void }
export interface AppProps {
  config: Config;
  initialScreen?: Screen;
  initialQuery?: string;
  directory?: string;
  provider?: SearchProvider;
  engine?: QBittorrent;
  setup?: boolean;
  initialSort?: Sort;
  initialMinSeeds?: number;
  initialFilter?: string;
  mouse?: boolean;
}

const settingFields: { key: keyof Config; label: string; secret?: boolean; hint: string }[] = [
  { key: 'jackettUrl', label: 'Jackett URL', hint: 'Open this dashboard in your browser to configure indexers.' },
  { key: 'jackettApiKey', label: 'Jackett API key', secret: true, hint: 'Copy the API key from the Jackett dashboard.' },
  { key: 'qbUrl', label: 'qBittorrent URL', hint: 'Enable Web UI in qBittorrent, or run qbittorrent-nox.' },
  { key: 'qbUsername', label: 'qBittorrent username', hint: 'The Web UI login username.' },
  { key: 'qbPassword', label: 'qBittorrent password', secret: true, hint: 'New installations print a temporary password in the service log.' },
  { key: 'defaultDirectory', label: 'Default directory', hint: 'Leave blank to use the directory where the command was launched.' },
  { key: 'sources', label: 'Preferred sources', hint: 'Comma-separated Jackett IDs; blank means all configured sources. Press i to list.' },
  { key: 'timeoutMs', label: 'Request timeout (ms)', hint: '100–300000 milliseconds.' },
  { key: 'downloadLimit', label: 'Download limit (bytes/s)', hint: '0 means unlimited. Applies when starting selected files.' },
  { key: 'uploadLimit', label: 'Upload limit (bytes/s)', hint: '0 means unlimited. Applies when starting selected files.' },
  { key: 'seedRatio', label: 'Seed ratio', hint: '-2 uses engine defaults; -1 is unlimited; otherwise a ratio such as 1.0.' },
];

export function App(props: AppProps) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [dimensions, setDimensions] = useState({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
  useEffect(() => {
    const resize = () => setDimensions({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
    stdout.on('resize', resize);
    return () => { stdout.off('resize', resize); };
  }, [stdout]);
  const pageSize = Math.max(2, Math.min(15, dimensions.rows - 14));
  const [config, setConfig] = useState(props.config);
  const [draft, setDraft] = useState(props.config);
  const provider = useMemo(() => props.provider || new Jackett(config), [props.provider, config]);
  const engine = useMemo(() => props.engine || new QBittorrent(config), [props.engine, config]);
  const [screen, setScreen] = useState<Screen>(props.setup ? 'settings' : props.initialScreen || 'search');
  const [query, setQuery] = useState(props.initialQuery || '');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [sort, setSort] = useState<Sort>(props.initialSort || 'seeds');
  const [filter, setFilter] = useState(props.initialFilter || '');
  const [minSeeds, setMinSeeds] = useState(props.initialMinSeeds || 0);
  const [sources, setSources] = useState(config.sources);
  const [index, setIndex] = useState(0);
  const [detail, setDetail] = useState<SearchResult>();
  const [directory, setDirectory] = useState(props.directory || config.defaultDirectory || process.cwd());
  const [staged, setStaged] = useState<StagedTorrent>();
  const [selected, setSelected] = useState<number[]>([]);
  const [downloads, setDownloads] = useState<Torrent[]>([]);
  const [status, setStatus] = useState(props.setup ? 'Enter edits a field. Press s to save, then t to test connections.' : 'Search across your configured sources. Press , for settings.');
  const [busy, setBusy] = useState('');
  const [tick, setTick] = useState(0);
  const [prompt, setPrompt] = useState<Prompt>();
  const [promptValue, setPromptValue] = useState('');
  const [confirmRemove, setConfirmRemove] = useState<Torrent>();
  const controller = useRef<AbortController>();
  const mounted = useRef(true);
  const operation = useRef(false);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; controller.current?.abort(); }; }, []);
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setTick(t => t + 1), 120);
    return () => clearInterval(timer);
  }, [busy]);

  const run = (label: string, action: (signal: AbortSignal) => Promise<void>) => {
    if (operation.current) return;
    operation.current = true;
    controller.current = new AbortController();
    setBusy(label);
    setStatus('');
    action(controller.current.signal).catch(e => { if (mounted.current) setStatus((e as Error).message); }).finally(() => {
      operation.current = false;
      if (mounted.current) setBusy('');
    });
  };
  const ask = (p: Prompt) => { setPromptValue(p.value); setPrompt(p); };
  const go = (next: Screen) => { setScreen(next); setIndex(0); setConfirmRemove(undefined); setPrompt(undefined); };
  const search = (text: string) => {
    if (!text.trim()) { setStatus('Enter a search query.'); return; }
    setQuery(text);
    setPrompt(undefined);
    run('Searching sources', async signal => {
      const response = await provider.search(text, sources, signal);
      setResults(response.results);
      setWarnings(response.warnings);
      go('results');
      setStatus(response.results.length ? `${response.results.length} unique result(s).` : 'No results. Try another query or change sources.');
    });
  };
  const editQuery = () => ask({ label: 'Search', value: query, submit: search });
  const initial = useRef(false);
  useEffect(() => {
    if (initial.current) return;
    initial.current = true;
    if (props.initialQuery) search(props.initialQuery);
    else if (screen === 'search') editQuery();
  }, []);

  useEffect(() => {
    if (screen !== 'downloads' || busy) return;
    const abort = new AbortController();
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const torrents = await engine.torrents(abort.signal);
        if (active) setDownloads(torrents.sort((a, b) => a.hash.localeCompare(b.hash)));
      } catch (e) { if (active) setStatus((e as Error).message); }
      finally { pending = false; }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => { active = false; abort.abort(); clearInterval(timer); };
  }, [screen, engine, busy]);

  const visible = useMemo(() => filterResults(results, sort, minSeeds, filter), [results, sort, minSeeds, filter]);
  const count = screen === 'results' ? visible.length : screen === 'downloads' ? downloads.length : screen === 'files' ? staged?.files.length || 0 : screen === 'settings' ? settingFields.length : 0;
  const cursor = Math.min(index, Math.max(0, count - 1));
  const pageStart = Math.floor(cursor / pageSize) * pageSize;
  useEffect(() => {
    if (!props.mouse || !stdout.isTTY || prompt || busy || !['results', 'files', 'downloads', 'settings'].includes(screen)) return;
    stdout.write('\x1b[?1000h\x1b[?1006h');
    return () => { stdout.write('\x1b[?1000l\x1b[?1006l'); };
  }, [props.mouse, stdout, prompt, busy, screen]);
  const showFiles = (value: StagedTorrent) => {
    setStaged(value);
    const videos = value.files.filter(f => /\.(mp4|mkv|webm|avi|mov|m4v|ogv)$/i.test(f.name));
    setSelected((videos.length ? videos : value.files).map(f => f.index));
    go('files');
    setStatus('Space toggles a file. Enter applies this selection and starts the download.');
  };
  const stage = (input: string) => run('Fetching metadata (Esc leaves task in Downloads)', async signal => {
    const value = await engine.stage(input, directory, signal);
    showFiles(value);
  });
  const openFiles = (torrent: Torrent) => run('Loading files', async signal => {
    const files = await engine.files(torrent.hash, signal);
    if (!files.length) throw new Error(isStopped(torrent) ? 'This task was paused before metadata arrived. Remove the staged task and add its magnet again to fetch metadata.' : 'Metadata is still loading. Wait and open this task again.');
    const tag = torrent.tags?.split(',').map(t => t.trim()).find(t => t.startsWith(stagePrefix)) || '';
    showFiles({ torrent, files, tag });
    if (!tag) setSelected(files.filter(f => f.priority > 0).map(f => f.index));
  });

  useInput((input, key) => {
    // Ink passes SGR mouse sequences through as input with the leading Esc removed.
    const mouse = input.match(/^\[<(\d+);(\d+);(\d+)([Mm])$/);
    if (mouse) {
      if (!props.mouse || busy || prompt || confirmRemove || mouse[4] !== 'M') return;
      const button = Number(mouse[1]);
      if (button === 64 || button === 65) { setIndex(Math.max(0, Math.min(count - 1, cursor + (button === 64 ? -1 : 1)))); return; }
      if (button !== 0) return;
      const firstRow = screen === 'results' ? 6 : screen === 'files' ? 7 : 5;
      const clicked = Number(mouse[3]) - firstRow + pageStart;
      if (clicked < pageStart || clicked >= Math.min(count, pageStart + pageSize)) return;
      setIndex(clicked);
      if (screen === 'results' && visible[clicked]) { setDetail(visible[clicked]); go('details'); }
      if (screen === 'files' && staged) {
        const file = staged.files[clicked];
        setSelected(selected.includes(file.index) ? selected.filter(id => id !== file.index) : [...selected, file.index]);
      }
      return;
    }
    if (key.escape) {
      if (busy) { controller.current?.abort(); setStatus('Cancelling request. Staged tasks can be recovered from Downloads.'); return; }
      if (prompt) { setPrompt(undefined); return; }
      if (confirmRemove) { setConfirmRemove(undefined); return; }
      go(screen === 'files' ? 'downloads' : screen === 'details' ? 'results' : 'search');
      return;
    }
    if (prompt) return;
    if (input === 'q') { controller.current?.abort(); exit(); return; }
    if (busy) return;
    if (confirmRemove) {
      if (input === 'y') {
        const torrent = confirmRemove;
        setConfirmRemove(undefined);
        run('Removing task', async () => { await engine.remove(torrent.hash); setStatus('Task removed; downloaded files were kept.'); });
      } else if (input === 'n') setConfirmRemove(undefined);
      return;
    }
    if (input === ',') { setDraft(config); go('settings'); return; }
    if (key.tab) { go(screen === 'downloads' ? 'results' : 'downloads'); return; }
    if (input === '/' && screen !== 'settings') { editQuery(); return; }
    if (key.upArrow) { setIndex(Math.max(0, cursor - 1)); return; }
    if (key.downArrow) { setIndex(Math.min(count - 1, cursor + 1)); return; }
    if (key.pageDown || input === ']') { setIndex(Math.min(Math.max(0, count - 1), cursor + pageSize)); return; }
    if (key.pageUp || input === '[') { setIndex(Math.max(0, cursor - pageSize)); return; }
    if (screen === 'settings') {
      if (key.return) {
        const field = settingFields[cursor];
        const value = draft[field.key];
        ask({ label: field.label, value: Array.isArray(value) ? value.join(',') : String(value), secret: field.secret, submit: text => {
          const parsed = field.key === 'sources' ? text.split(',').map(s => s.trim()).filter(Boolean) : typeof value === 'number' ? Number(text) : text;
          setDraft({ ...draft, [field.key]: parsed });
          setPrompt(undefined);
          setStatus('Edited. Press s to save settings.');
        } });
      }
      if (input === 's') run('Saving settings', async () => {
        const valid = validateConfig(draft);
        await saveConfig(valid);
        setConfig(valid);
        setSources(valid.sources);
        setDirectory(valid.defaultDirectory || props.directory || process.cwd());
        setStatus(`Saved to ${configPath()}. Press t to test connections.`);
      });
      if (input === 't') run('Testing connections', async () => {
        const reports = await doctor(validateConfig(draft));
        setStatus(reports.map(r => `${r.ok ? 'OK' : 'FAIL'} ${r.service}: ${r.message}`).join(' | '));
      });
      if (input === 'i') run('Listing configured sources', async signal => {
        const values = await new Jackett(validateConfig(draft)).sources(signal);
        setStatus(values.length ? values.map(s => `${s.id} (${s.name})`).join(', ') : 'No sources configured. Add indexers in the Jackett dashboard.');
      });
      return;
    }
    if (input === 'a' && (screen === 'search' || screen === 'downloads')) {
      ask({ label: 'Magnet, torrent URL, or local .torrent path', value: '', submit: value => { setPrompt(undefined); stage(value); } }); return;
    }
    if (screen === 'search' && key.return) { editQuery(); return; }
    if (screen === 'results') {
      if (input === 's') { setSort(sort === 'seeds' ? 'size' : sort === 'size' ? 'title' : 'seeds'); setIndex(0); }
      if (input === 'f') ask({ label: 'Filter title', value: filter, submit: value => { setFilter(value); setIndex(0); setPrompt(undefined); } });
      if (input === 'm') ask({ label: 'Minimum seeds', value: String(minSeeds), submit: value => {
        if (!/^\d+$/.test(value)) { setStatus('Minimum seeds must be a nonnegative integer.'); return; }
        setMinSeeds(Number(value)); setIndex(0); setPrompt(undefined);
      } });
      if (input === 'i') ask({ label: 'Source IDs (comma-separated; blank = all configured)', value: sources.join(','), submit: value => {
        setSources(value.split(',').map(s => s.trim()).filter(Boolean)); setPrompt(undefined); setStatus('Sources changed. Press / then Enter to search again.');
      } });
      if (key.return && visible[cursor]) { setDetail(visible[cursor]); go('details'); }
    }
    if (screen === 'details') {
      if (input === 'd') ask({ label: 'Destination directory', value: directory, submit: value => { setDirectory(value); setPrompt(undefined); } });
      if (key.return && detail) stage(detail.url);
    }
    if (screen === 'files' && staged) {
      if (input === ' ') {
        const file = staged.files[cursor];
        if (file) setSelected(selected.includes(file.index) ? selected.filter(id => id !== file.index) : [...selected, file.index]);
      }
      if (input === 'a') setSelected(selected.length === staged.files.length ? [] : staged.files.map(f => f.index));
      if (key.return) run('Applying file selection', async () => {
        await engine.startSelected(staged, selected);
        go('downloads');
        setStatus('Download started. You can close this UI; qBittorrent keeps running.');
      });
    }
    if (screen === 'downloads') {
      const torrent = downloads[cursor];
      if (input === 'd') ask({ label: 'Destination for new torrents', value: directory, submit: value => { setDirectory(value); setPrompt(undefined); } });
      if (!torrent) return;
      if (key.return) openFiles(torrent);
      if (input === 'p') run('Pausing download', async () => { await engine.pause(torrent.hash); setStatus('Paused.'); });
      if (input === 'r') {
        if (isStaged(torrent)) { openFiles(torrent); return; }
        run('Resuming download', async () => { await engine.resume(torrent.hash); setStatus('Resumed.'); });
      }
      if (input === 'x') setConfirmRemove(torrent);
      if (input === 'l') ask({ label: 'Download bytes/s, upload bytes/s, seed ratio', value: `${config.downloadLimit},${config.uploadLimit},${config.seedRatio}`, submit: value => {
        const values = value.split(',').map(Number);
        if (values.length !== 3) { setStatus('Enter three numbers separated by commas.'); return; }
        setPrompt(undefined);
        run('Setting limits', async () => { await engine.limits(torrent.hash, values[0], values[1], values[2]); setStatus('Limits updated for this torrent.'); });
      } });
    }
  });

  const row = (text: string, active: boolean, key: string | number) => <Text key={key} color={active ? 'cyan' : undefined} inverse={active} wrap="truncate">{active ? '› ' : '  '}{safeText(text)}</Text>;
  const selectedTorrent = downloads[cursor];
  return <Box flexDirection="column" width={Math.max(20, dimensions.columns)} paddingX={1}>
    <Box justifyContent="space-between"><Text bold color="cyan" wrap="truncate">TORRENT / {screen.toUpperCase()}</Text><Text dimColor wrap="truncate">, settings · q quit</Text></Box>
    <Text dimColor>Search → Select → Choose files → Download</Text>
    <Box flexDirection="column" marginY={1} minHeight={3}>
      {screen === 'search' && <><Text bold>Find your next download.</Text><Text>Enter or / search · a add magnet / torrent file · Tab downloads</Text><Text dimColor>Sources: {sources.join(', ') || 'all configured in Jackett'}</Text></>}
      {screen === 'results' && <>
        <Text bold wrap="truncate">“{safeText(query)}” · {visible.length} results · sort: {sort}</Text>
        <Text dimColor wrap="truncate">Sources: {sources.join(', ') || 'all'} · seeds ≥ {minSeeds} · filter: {safeText(filter) || 'none'}</Text>
        {visible.slice(pageStart, pageStart + pageSize).map((r, n) => row(`${r.title}  |  ${bytes(r.size)}  |  ${r.seeds} seeds  |  ${r.source}`, cursor === pageStart + n, r.id))}
        {!visible.length && <Text>No matching results. Try / to search again, f to clear the filter, or m to lower minimum seeds.</Text>}
        <Text dimColor>Enter select · s sort · f filter · m seeds · i sources · / search</Text>
        {warnings.length > 0 && <Text color="yellow" wrap="truncate">{safeText(warnings.join(' | '))}</Text>}
      </>}
      {screen === 'details' && detail && <>
        <Text bold>{safeText(detail.title)}</Text>
        <Text>{bytes(detail.size)} · {detail.seeds} seeds · {detail.peers} peers · {safeText(detail.source)}</Text>
        <Text>Destination: {safeText(directory)}</Text>
        <Text dimColor>{isLocalEngine(config.qbUrl) ? 'Local qBittorrent path' : 'Path is on the remote qBittorrent server'}</Text>
        <Text>Enter fetch metadata and choose files · d change directory · Esc back</Text>
      </>}
      {screen === 'files' && staged && <>
        <Text bold wrap="truncate">{safeText(staged.torrent.name)}</Text>
        <Text>{selected.length}/{staged.files.length} selected · {bytes(staged.files.filter(f => selected.includes(f.index)).reduce((sum, f) => sum + f.size, 0))}</Text>
        <Text dimColor wrap="truncate">Destination: {safeText(staged.torrent.save_path)}</Text>
        {staged.files.slice(pageStart, pageStart + pageSize).map((f, n) => row(`${selected.includes(f.index) ? '[x]' : '[ ]'} ${f.name}  |  ${bytes(f.size)}`, cursor === pageStart + n, f.index))}
        <Text>Space toggle · a all/none · Enter start selected · Esc leave in Downloads</Text>
      </>}
      {screen === 'downloads' && <>
        <Text bold>{downloads.length} task(s) · background downloads continue after quitting</Text>
        {downloads.slice(pageStart, pageStart + pageSize).map((t, n) => row(`${t.name}  |  ${(t.progress * 100).toFixed(1)}%  |  ${isStaged(t) ? 'choose files' : t.state}  |  ↓ ${bytes(t.dlspeed)}/s`, cursor === pageStart + n, t.hash))}
        {!downloads.length && <Text>No downloads yet. Press a to add a torrent, or / to search.</Text>}
        {selectedTorrent && <>
          <Text dimColor>{isStopped(selectedTorrent) ? 'Paused' : safeText(selectedTorrent.state)} · ↑ {bytes(selectedTorrent.upspeed)}/s · ETA {eta(selectedTorrent.eta)} · {selectedTorrent.num_seeds} seeds / {selectedTorrent.num_leechs} peers</Text>
          <Text dimColor>Saved to: {safeText(selectedTorrent.save_path)}</Text>
        </>}
        <Text>Enter files · p pause · r resume · x remove · l limits · a add · d directory</Text>
      </>}
      {screen === 'settings' && <>
        <Text bold>{props.setup ? 'First-run setup' : 'Settings'} · saved credentials are private to your user</Text>
        {settingFields.slice(pageStart, pageStart + pageSize).map((field, n) => {
          const value = draft[field.key];
          return row(`${field.label}: ${field.secret ? (value ? '••••••••' : '(not set)') : Array.isArray(value) ? value.join(', ') || 'all configured' : String(value) || '(use current directory)'}`, cursor === pageStart + n, field.key);
        })}
        <Text dimColor>{settingFields[cursor].hint}</Text>
        <Text>Enter edit · s save · t test connections · i list sources · Esc search</Text>
        <Text dimColor>Use Jackett’s dashboard to add sources. Enable qBittorrent’s Web UI.</Text>
      </>}
    </Box>
    {count > 0 && <Text dimColor>↑↓ navigate · [ ] page · {cursor + 1}/{count}</Text>}
    {busy && <Text color="yellow">{'⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[tick % 10]} {busy}</Text>}
    {!!status && <Text color="yellow">{safeText(status)}</Text>}
    {confirmRemove && <Text color="red">Remove “{safeText(confirmRemove.name)}” from qBittorrent? Files will be kept. y / n</Text>}
    {prompt && <Box><Text color="cyan">{prompt.label}: </Text><TextInput value={promptValue} onChange={setPromptValue} onSubmit={prompt.submit} mask={prompt.secret ? '•' : undefined} /></Box>}
  </Box>;
}
