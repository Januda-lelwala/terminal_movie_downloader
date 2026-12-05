# Terminal Torrent Downloader

Search multiple torrent sources, choose files, and manage downloads from an Ink terminal interface. Downloads run in qBittorrent and continue when you close the terminal.

## Get started

Requires **Node.js 18+**, **qBittorrent 4.6+**, and **Jackett**. The tool connects to these services; it does not install or launch them automatically.

```bash
npm install
npm run build
./dist/cli.js setup
```

For a global `torrent` command, run `npm link` from this directory. You can also use `npm start -- <command>` or `./dist/cli.js <command>` without a global install.

1. Start qBittorrent with its Web UI enabled, or run `qbittorrent-nox`. Its usual Web UI address is `http://127.0.0.1:8080`. Use the credentials from your installation; recent versions print a temporary password in their startup log. Set a permanent password through the Web UI.
2. Install and start [Jackett](https://github.com/Jackett/Jackett#installation-on-linux-amdx64). Open its dashboard, usually `http://127.0.0.1:9117`, add your desired indexers, and copy the API key.
3. In `setup`, enter both service URLs, the Jackett API key, and qBittorrent credentials. Press **s** to save, then **t** to test the connections.
4. Press **Esc** to leave settings, then **Enter** to search.

Jackett includes definitions for **The Pirate Bay** (`thepiratebay`), **YTS** (`yts`), **Internet Archive** (`internetarchive`), and many other indexers. Add and test sources in Jackett first. Availability depends on each site and your network; the CLI searches the indexers you have configured rather than maintaining its own scraper or mirror list.

```bash
./dist/cli.js doctor
./dist/cli.js search "big buck bunny"
./dist/cli.js search "big buck bunny" --source internetarchive
./dist/cli.js --dir ~/Videos
./dist/cli.js downloads
```

## Terminal controls

| Screen | Controls |
| --- | --- |
| Everywhere | **↑/↓** navigate, **[ / ]** or **PageUp/PageDown** page, **Tab** toggle downloads/results, **/** search, **,** settings, **q** quit |
| Search | **Enter** enter a query, **a** add a magnet, URL, or local torrent file |
| Results | **Enter** details, **s** cycle sort, **f** filter title, **m** minimum seeds, **i** change search source IDs |
| Details | **d** edit destination, **Enter** fetch metadata and choose files |
| Files | **Space** toggle file, **a** all/none, **Enter** apply selection and start |
| Downloads | **Enter** choose/edit files, **p** pause, **r** resume, **x** remove task, **l** speed/seeding limits, **a** add, **d** destination for new tasks |
| Settings | **Enter** edit field, **s** save, **t** test connections, **i** list configured source IDs |
| Prompts | **Enter** submit, **Esc** cancel; other keys enter text |

**Esc** returns to the previous screen. During metadata loading or search, it cancels the request. A torrent already submitted to qBittorrent remains visible in Downloads.

Optional mouse controls are available in terminals supporting SGR mouse reporting:

```bash
./dist/cli.js --mouse
```

Click a search result to open its details; click a file checkbox to toggle it. Click download/settings rows to select them, then use their keyboard actions. The wheel moves the selection. Mouse mode uses the terminal's alternate screen and restores normal terminal behavior when you quit. Keyboard controls work without mouse mode.

## Destinations and file selection

The default destination is the directory where you launched the command, unless you save a default directory in settings. Override it with `--dir` or change it on the details screen.

Magnets load metadata with qBittorrent's `MetadataReceived` stop condition. Torrent files are added paused. You choose files before payload downloading starts. Video files are selected by default; if there are no recognized video files, all files are initially selected. At least one file must remain selected when starting.

Leaving the file picker keeps the task staged in qBittorrent. Open **Downloads → Enter** to finish the selection later. Tasks are marked with a `terminal-torrent-staging-…` tag so they can be recovered after a UI restart. If you manually pause a magnet before metadata arrives, remove the staged task and add the magnet again to restart metadata loading.

qBittorrent can create a torrent's own subdirectory beneath your destination. It may also retain internal piece data for unselected files when selected files share a piece boundary. Removing a task through this tool **keeps downloaded files**.

For a remote qBittorrent service, enter an absolute destination **on that server**. For a containerized engine, use a path mounted inside its container. A local forwarded URL does not translate host paths into container paths.

## Script usage

Search and download listings produce JSON when not attached to a terminal. `--json` explicitly requests this behavior.

```bash
./dist/cli.js search "big buck bunny" --json --sort seeds --min-seeds 1 --page 1 --limit 25
./dist/cli.js sources
./dist/cli.js downloads --json

# Stage and print available file indices, without starting the payload download:
./dist/cli.js add ./example.torrent --dir ~/Videos

# Fetch metadata and immediately download all files or specific file indices:
./dist/cli.js add 'magnet:?xt=urn:btih:…' --all --dir ~/Videos
./dist/cli.js add ./example.torrent --files 0,2 --dir ~/Videos

./dist/cli.js pause <full-hash>
./dist/cli.js resume <full-hash>
./dist/cli.js remove <full-hash>
```

Resume requires file selection to be completed for staged tasks. `add` accepts HTTP(S) torrent downloads, HTTP-to-magnet redirects, magnet links, and local `.torrent` files. Files larger than 20 MiB are rejected. Duplicate torrents already in the engine are reported instead of silently modifying the existing task.

## Configuration

Settings are stored in `$XDG_CONFIG_HOME/terminal-torrent/config.json`, or `~/.config/terminal-torrent/config.json` by default. Credentials are stored with file permissions `0600` and masked in the UI. `./dist/cli.js config` shows effective settings with secrets redacted.

Environment variables override saved settings:

| Variable | Purpose |
| --- | --- |
| `TORRENT_CONFIG` | Override config file path |
| `JACKETT_URL` | Jackett base URL |
| `JACKETT_API_KEY` | Jackett API key |
| `QBITTORRENT_URL` | qBittorrent Web UI base URL |
| `QBITTORRENT_USERNAME` | Web UI username |
| `QBITTORRENT_PASSWORD` | Web UI password |
| `TORRENT_DIRECTORY` | Default destination directory |

Saved `sources` is an array of preferred Jackett indexer IDs; an empty array means all configured indexers. Speed limits use **bytes per second**, with `0` meaning unlimited. `seedRatio` accepts `-2` for engine defaults, `-1` for unlimited, or a nonnegative ratio. Limits apply per torrent when starting selected files; the Downloads screen can update them for an existing torrent. The engine's configured share-limit action determines what happens when its seeding limit is reached.

`doctor` exits with a failure status when authentication, engine version, or source configuration needs attention. A failing search source produces a warning while successful sources still return results. Search sorting, title filtering, duplicate removal, and pagination operate on the results returned by the indexers; the tool does not crawl every historical result on a site.

## Development and verification

```bash
npm run dev
npm run check
npm test
```

The normal suite tests Torznab parsing and discovery, partial provider failures, duplicate results, request cancellation/timeouts, config permissions, HTTP-to-magnet redirects, qBittorrent 4/5 API differences, file-selection ordering, authentication renewal, terminal navigation, resizing, and credential masking.

An optional integration suite requires a **dedicated local qBittorrent instance**. It adds and removes test tasks, downloads the freely distributed [Big Buck Bunny trailer](https://download.blender.org/peach/trailer/trailer_400p.ogg), verifies the downloaded bytes and omitted files, and closes/reopens the actual Ink UI while the engine keeps downloading. Test data remains in temporary directories for inspection.

```bash
QBITTORRENT_TEST_URL=http://127.0.0.1:18081 \
QBITTORRENT_TEST_PASSWORD='your-test-password' \
npm run test:integration
```

Set `TEST_VIDEO_PATH` to reuse a local copy of the trailer. To also test magnet metadata transfer between two real engines, set `QBITTORRENT_SEED_URL`, optionally `QBITTORRENT_SEED_PASSWORD`, and `QBITTORRENT_SEED_PEER` (the seed engine's BitTorrent address, default `127.0.0.1:16881`). The seed engine must be a separate dedicated instance.

Implementation modules: `ui.tsx` contains the Ink screens, `search.ts` implements the replaceable search-provider interface, `qbittorrent.ts` handles the engine, and `config.ts` manages settings. Streaming and automatic media organization are deferred as described in [PLAN.md](PLAN.md).
