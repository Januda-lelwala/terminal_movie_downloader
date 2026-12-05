# Terminal Torrent Downloader — Build Plan

Build a terminal tool that lets users search torrents across multiple sources, select a result, and download selected files to a chosen directory through a friendly terminal interface.

## Architecture

- **TypeScript + React Ink:** interactive terminal interface.
- **Jackett:** search across configured torrent indexers through a common interface.
- **qBittorrent (`qbittorrent-nox`):** background download engine controlled through its authenticated WebUI API.

References: [Ink](https://github.com/vadimdemedes/ink), [Jackett](https://github.com/Jackett/Jackett), [qBittorrent API](https://github.com/qbittorrent/qBittorrent/wiki/WebUI-API-%28qBittorrent-5.0%29).

## User Experience

```text
$ torrent

Search: big buck bunny
Source: All sources       Sort: Seeds ↓

  Title                         Size      Seeds   Source
› Big Buck Bunny 1080p           900 MB    120     …
  Big Buck Bunny 720p            450 MB     85     …

↑↓ Navigate   Enter Select   / Search   Tab Downloads
```

Selecting a result opens its details, destination directory, and file picker. Starting the download shows progress, speed, peers, and estimated time remaining.

## Implementation Steps

### 1. Create the CLI and Ink Interface

- Provide `torrent`, `torrent search "query"`, and `torrent downloads` commands.
- Build search, results, details, downloads, and settings screens.
- Support keyboard navigation first, with mouse selection where terminal support permits.
- Add responsive layouts, loading indicators, and readable errors.

### 2. Connect Search Providers

- Start with a Jackett adapter so users can configure multiple supported indexers.
- Verify current support and availability for requested sources such as The Pirate Bay and YTS during implementation.
- Normalize results into title, size, seeds, peers, source, and download reference.
- Add sorting, filters, pagination, duplicate detection, and per-provider timeouts.
- Keep an adapter interface for adding direct providers later.

### 3. Connect the Download Engine

- Connect to a local `qbittorrent-nox` service through its authenticated API.
- Accept magnet links and torrent files.
- Default to the directory where the command was launched; allow `--dir` to override it.
- Fetch metadata before showing selectable files.
- Support pause, resume, cancel, speed limits, and configurable seeding.
- Keep downloads running when the terminal interface closes.

### 4. Make Setup Straightforward

- Check qBittorrent and Jackett connections during first-run setup.
- Save source preferences, default directory, and connection settings.
- Provide `torrent doctor` to diagnose missing services and connection failures.
- Clearly distinguish local destination paths from remote-server paths if remote support is added.

### 5. Verify the Complete Workflow

- Test search normalization, duplicate results, provider failures, and authentication.
- Test navigation and terminal resizing.
- Run an end-to-end download using a freely distributed video.
- Verify that selected files arrive in the requested directory and that downloads survive a UI restart.

## First Release Scope

Multi-source search → select result → choose directory and files → download → manage progress.

Streaming and automatic media organization can follow in later releases.

## Implementation Status

- [x] CLI and Ink screens, keyboard navigation, responsive lists, optional SGR mouse selection.
- [x] Jackett provider discovery, multi-source search, partial failure handling, sorting, filtering, deduplication, and pagination.
- [x] qBittorrent integration, magnet/torrent metadata staging, directory and file selection, background downloads, pause/resume/remove, and per-torrent limits.
- [x] First-run settings, private credential persistence, source preferences, environment overrides, and connection diagnostics.
- [x] Automated protocol and UI tests, plus real-engine download and magnet metadata integration tests.

Verified with qBittorrent 4.6.3 and Jackett 0.25.97. Live Internet Archive search returned 100 results for “big buck bunny”. A real-engine test downloaded and verified the 4,360,399-byte Blender trailer, omitted an unselected file, and confirmed that downloading continued across two UI sessions. A second real-engine test fetched magnet metadata from a peer and stopped before downloading payload. The qBittorrent 5 API branch is covered by protocol tests.

See [README.md](README.md) for service setup, commands, configuration, controls, and instructions for repeating the tests. qBittorrent and Jackett remain separately managed runtime services.
