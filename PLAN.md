# Terminal Torrent Downloader — Current Build Plan

The original design used qBittorrent and Jackett. The user's revised requirement is a self-contained tool, with no separately installed torrent client or search service. The implementation now bundles a BitTorrent engine and queries sites directly.

## Architecture

- TypeScript, React, and Ink for the terminal interface.
- Direct adapters for The Pirate Bay, YTS, Internet Archive, and Nyaa.
- An embedded WebTorrent library running in the app's automatically launched background process.
- A private local Unix socket for CLI/engine communication.
- Persistent task state, metadata, selections, and download destinations.

## Delivered

- [x] Search, results, details, file selection, downloads, and optional preferences screens.
- [x] Keyboard and optional SGR mouse navigation, filtering, sorting, deduplication, and pagination.
- [x] Direct multi-source search, per-source timeouts, and partial failure warnings without API keys.
- [x] Magnet, local torrent file, and HTTP(S) torrent input.
- [x] Metadata-only staging before selecting payload files.
- [x] Directory and file selection, pause/resume/remove, per-torrent speed limits, and seeding ratios.
- [x] Background downloads, automatic engine startup, private socket permissions, and persistence across process restarts.
- [x] Configuration migration that drops obsolete service credentials.
- [x] Automated adapter/UI tests and real embedded-engine download/metadata tests.

## Verification

The embedded-engine integration test downloaded and hash-verified a 4,360,399-byte freely distributed Blender trailer, omitted an unselected file, checked pause/resume, and restored a download across both UI and engine-process restarts. A second test fetched magnet metadata from a TCP peer without downloading payload before file selection. Neither test requires qBittorrent or Jackett.

## Limits and Future Work

Built-in adapters need maintenance when sites change. Pure v2-only torrents and WebRTC-only browser swarms are unsupported. Streaming and automatic media organization remain future work. See [README.md](README.md) for commands, preferences, and development instructions.
