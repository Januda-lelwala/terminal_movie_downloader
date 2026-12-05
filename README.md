# Torrdown

Search torrent sites, choose files, and download them directly from your terminal. **No qBittorrent, Jackett, API keys, or separately installed torrent client required.**

The app bundles a Node.js BitTorrent engine and direct site adapters. It uses open-source npm libraries (including Ink, React, and WebTorrent); it still needs internet access to torrent sites, trackers, and peers.

## Start

Requires **Node.js 18+** and npm.

```bash
npm install
npm run build
./dist/cli.js
```

No setup wizard is required. Press Enter, type a query, and choose a result. You can also launch directly into a search:

```bash
./dist/cli.js search "big buck bunny"
./dist/cli.js --mouse
./dist/cli.js --dir ~/Videos
```

To install the `torrdown` command for your user:

```bash
NPM_CONFIG_PREFIX="$HOME/.local" npm link
```

Ensure `~/.local/bin` is on your PATH. Then use `torrdown`, `torrdown search "big buck bunny"`, or `torrdown --mouse` from any directory. The linked command uses this project, so keep the project directory in place and rebuild after source changes. Without a global install, `npm start -- <command>` also works.

## Search sources

The built-in adapters query these sites directly:

| ID | Source |
| --- | --- |
| `thepiratebay` | The Pirate Bay's APIBay endpoint |
| `yts` | YTS movie API |
| `internetarchive` | Internet Archive movie torrents |
| `nyaa` | Nyaa RSS search |

```bash
./dist/cli.js sources
./dist/cli.js search "big buck bunny" --source internetarchive
./dist/cli.js search "big buck bunny" --source thepiratebay,yts
```

An unavailable or blocked provider produces a warning while other providers continue. Site availability and torrent health depend on the network and peers. The adapters need maintenance when sites change; editable `providerUrls` in the config allow updating their base URLs without installing another application. Internet Archive does not report seed counts in its search results, so its seed/peer counts appear as zero.

The results are deduplicated and can be sorted, filtered, and paged. Pagination applies to the returned result set; this is not an exhaustive crawler of every result on each website.

## Download workflow

1. Search and select a result with **↑/↓ + Enter**, or click it in mouse mode.
2. Press **d** to change the destination directory.
3. Press **Enter** to fetch metadata and show the files.
4. Use **Space** to select files, then **Enter** to start.
5. Press **Tab** to manage downloads.

Files go to the directory where the command was launched, unless you set `--dir` or save a default directory. Torrents can include their own subdirectory beneath your destination.

Metadata loading does not select payload pieces. Video files are checked by default in the file picker; otherwise all files are initially checked. Leaving the picker keeps the task staged. Return through Downloads and press Enter to finish choosing files. Staged tasks paused before metadata arrives can resume metadata loading with **r**.

## Controls

| Screen | Keys |
| --- | --- |
| Everywhere | **↑/↓** navigate, **[ / ]** or **PageUp/PageDown** page, **Tab** downloads/results, **/** search, **,** preferences, **q** quit |
| Search | **Enter** enter query; **a** add magnet, URL, or torrent file |
| Results | **Enter** details, **s** sort, **f** title filter, **m** minimum seeds, **i** source IDs |
| Details | **d** destination, **Enter** fetch metadata |
| Files | **Space** toggle, **a** all/none, **Enter** start selected files |
| Downloads | **Enter** choose/edit files, **p** pause, **r** resume, **x** remove task, **l** limits, **a** add, **d** destination for new tasks |
| Preferences | **Enter** edit, **s** save, **t** diagnostics, **i** list sources |
| Text prompts | **Enter** submit, **Esc** cancel |

**Esc** goes back or cancels the current request. An already-added task remains in Downloads. **q** closes the UI; downloads keep running.

`--mouse` enables SGR mouse reporting in compatible terminals. Click results to open details, click files to toggle checkboxes, and use the wheel to move the selection. Click download/preference rows to select them, then use keyboard actions. Mouse mode restores your terminal on exit.

## Background engine

The app automatically starts its **own bundled engine process** when downloads need it. It is part of this package, not a separate service you install or configure. It communicates with the CLI over a private local Unix socket; no Web UI or HTTP API is exposed.

```bash
./dist/cli.js downloads
./dist/cli.js engine status
./dist/cli.js engine stop
```

Closing the UI leaves the bundled engine running. Pausing closes that torrent's peer connections and saves progress. Torrent metadata, selections, destinations, and settings are saved; if the engine stops or the computer restarts, the next download command starts it again and restores running tasks. Automatic startup at system boot is not installed.

`engine stop` stops the process gracefully. Saved running tasks resume when you next use a download command. When no active torrents remain, the engine exits after 60 seconds without requests.

The engine supports ordinary BitTorrent v1/hybrid torrents through TCP peers, DHT, trackers, peer exchange, and HTTP web seeds. Pure v2-only torrents and browser WebRTC-only swarms are not supported. uTP and automatic router port mapping are disabled; outbound TCP peer connections do not require manual port setup.

Unselected files that share a piece boundary may need a few bytes fetched to verify a selected file. Such boundary data is kept in the app's state cache rather than materializing unselected files in your download directory. Removing tasks keeps downloaded files and internal cached pieces.

## Script usage

Search and download listings produce JSON when not attached to a terminal; `--json` explicitly requests it.

```bash
./dist/cli.js search "big buck bunny" --json --sort seeds --page 1 --limit 25
./dist/cli.js downloads --json

# Stage and print file indices without starting the payload download:
./dist/cli.js add ./example.torrent --dir ~/Videos

# Start all files or the chosen file indices:
./dist/cli.js add ./example.torrent --all --dir ~/Videos
./dist/cli.js add ./example.torrent --files 0,2 --dir ~/Videos
./dist/cli.js add 'magnet:?xt=urn:btih:…' --all

./dist/cli.js pause <full-hash>
./dist/cli.js resume <full-hash>
./dist/cli.js remove <full-hash>
```

`add` accepts local torrent files, HTTP(S) torrent downloads, HTTP-to-magnet redirects, and magnet links. Torrent files are limited to 20 MiB. Duplicate torrents are reported instead of modifying an existing task. Removing a task **keeps its downloaded files**.

## Optional preferences

```bash
./dist/cli.js setup
./dist/cli.js config
./dist/cli.js doctor
```

Preferences cover default directory, source IDs, timeout, download/upload limits, and seeding ratio. Speeds use **bytes per second**, with `0` meaning unlimited. `seedRatio` accepts `-2` for the built-in default ratio of 1, `-1` for unlimited, `0` to stop after completing the selected files, or another nonnegative ratio. Limits apply per torrent when starting selected files and can be updated in Downloads.

- Config: `$XDG_CONFIG_HOME/terminal-torrent/config.json`, normally `~/.config/terminal-torrent/config.json`.
- Download state, socket, logs, and boundary-piece cache: `$XDG_STATE_HOME/terminal-torrent`, normally `~/.local/state/terminal-torrent`.
- Overrides: `TORRENT_CONFIG`, `TORRENT_STATE_DIR`, and `TORRENT_DIRECTORY`.

Configuration and saved task files use permissions `0600`; the state directory is private to your user. Old qBittorrent/Jackett fields are ignored and omitted when preferences are next saved. Existing downloads in an external qBittorrent installation are not imported or modified.

## Development and verification

```bash
npm run dev
npm run check
npm test
npm run test:integration
```

The normal suite covers all four source formats, partial provider failures, filtering/deduplication, timeouts/cancellation, config migration, redirects, CLI usage, and Ink keyboard/mouse navigation and resizing.

The integration suite starts the bundled engine in an isolated temporary directory. It downloads the freely distributed [Big Buck Bunny trailer](https://download.blender.org/peach/trailer/trailer_400p.ogg), verifies its bytes, omits an unselected file, checks pause/resume and persistence across UI and engine restarts, and fetches magnet metadata from a local TCP peer. No third-party services are needed. Set `TEST_VIDEO_PATH` to reuse a local trailer copy; otherwise the suite fetches it from Blender's server. Test download files remain in temporary directories for inspection.

The BitTorrent dependencies are pinned/overridden for Node 18 compatibility. `npm audit` currently reports an advisory in the transitive `ip` package used by the tracker package's server-side address checks. This app uses tracker clients and does not run a tracker server. Review upstream dependency updates before distributing the tool broadly.

Source adapters live in `src/search.ts`; the foreground engine client is `src/engine.ts`; the automatically launched process is `src/daemon.ts`; downloads and persistence are implemented in `src/runtime.ts`.
