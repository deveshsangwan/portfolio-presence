# API Reference

## Core

- `definePresence(config)`: creates a presence client.
- `presence.recordListening(input)` records the last song and invalidates the snapshot.
- `memoryStore()`: local async key-value store.

## Sources

- `githubSource(options)`: creates a Building source from public or allowlisted GitHub repos.
- `wakatimeSource(options)`: creates a Building source from allowlisted WakaTime projects.
- `lastFmSource(options)`: creates a Listening source from Last.fm recent tracks.
- [`listeningEventSource(options)`](/recipes/apple-music) records a Listening card.
  Pass `store` and optionally `key`, `label`, `sourceName` and `ttlSeconds`.
  The default key is `portfolio-presence:listening:last`.
- `playedEventSource(options)`: creates a recordable Playing source.

## Next.js

- `createPresenceGetHandler(presence, options?)`: returns a public GET handler.
- `createListeningIngestHandler(presence, options)` protects listening POSTs with the same `secret` and optional `headerName` options as played events.
- `createPlayedIngestHandler(presence, options)`: returns a protected POST handler.

## React

- `usePresence(endpoint?, options?)`: fetches a presence snapshot from the browser.

## Main Types

- `PresenceSnapshot`
- `PresenceCard`
- `PresenceStore`
- `PresenceSource`
- `ListeningInput`
- `RecordableListeningSource`
- `PlayedInput`
