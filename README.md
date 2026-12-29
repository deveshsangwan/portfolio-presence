# portfolio-presence

Privacy-first presence snapshots for portfolio sites.

Full documentation: https://deveshsangwan.github.io/portfolio-presence/

`portfolio-presence` turns a few low-maintenance activity sources into a small
public JSON snapshot you can render however you want. It is designed for
portfolio cards like:

- Building: latest selected GitHub or WakaTime project
- Playing: latest game recorded by an iOS Shortcut
- Listening to: Last.fm recent track or the last song sent by an iPhone Shortcut

It is not a realtime presence system. The intended shape is "last known public
activity, cached and safe to display."

## Install

```sh
pnpm add portfolio-presence
```

## Package Shape

The package is hybrid by design:

- `portfolio-presence`: framework-neutral core, sources, store interface
- `portfolio-presence/next`: Next.js App Router compatible route helpers
- `portfolio-presence/react`: optional headless client hook

There are no runtime dependencies. React is an optional peer dependency used
only by the `/react` export.

## Development

See [CONTRIBUTING.md](https://github.com/deveshsangwan/portfolio-presence/blob/main/CONTRIBUTING.md) for local checks, the `tsc-rs` compiler
setup, and the tools that still require the JavaScript TypeScript API.

## Configure Presence

Create a shared server-side module:

```ts
// lib/presence.ts
import {
  definePresence,
  githubSource,
  lastFmSource,
  memoryStore,
  playedEventSource
} from "portfolio-presence";

const store = memoryStore();

export const presence = definePresence({
  cache: {
    store,
    ttlSeconds: 60
  },
  sources: {
    building: githubSource({
      username: "deveshsangwan",
      ...(process.env.GITHUB_TOKEN && { token: process.env.GITHUB_TOKEN }),
      mode: "public",
      excludeRepos: ["old-demo", "test-repo"],
      includeForks: false,
      includeArchived: false
    }),
    playing: playedEventSource({
      store
    }),
    listening: lastFmSource({
      username: process.env.LASTFM_USERNAME!,
      apiKey: process.env.LASTFM_API_KEY!,
      blockedArtists: [],
      blockedTracks: []
    })
  },
  fallbacks: {
    building: {
      title: "Investment Sync",
      href: "https://github.com/deveshsangwan/investment-sync"
    },
    playing: {
      title: "MCOC",
      platform: "ios"
    }
  }
});
```

WakaTime can provide the Building card instead of GitHub. Configure it in the
shared server-side module:

```ts
import { definePresence, wakatimeSource } from "portfolio-presence";

export const presence = definePresence({
  sources: {
    building: wakatimeSource({
      apiKey: process.env.WAKATIME_API_KEY ?? "",
      projects: [
        "portfolio-presence",
        {
          name: "private-client-platform",
          label: "Customer Platform",
          href: "https://example.com/products/platform"
        }
      ]
    })
  }
});
```

Only allowlisted projects can appear. Use a public `label` whenever the
WakaTime project name is private. The source calls WakaTime's Projects endpoint
and does not request heartbeat or filename data.

`cache.ttlSeconds` controls snapshot freshness and is passed to the configured
store as its physical TTL. `cache.lastGoodTtlSeconds` is optional: omit it to
keep last-good recovery data indefinitely, or set it to expire that data.
Only fresh source cards update recovery data, and each kind has its own expiry.
Other outcomes leave recovery data untouched while the current snapshot still
reflects the source outcome.
For the played-event key, pass `ttlSeconds` to `playedEventSource`. A zero TTL
means that key is not retained. TTLs must be finite, non-negative numbers.

When using Redis or another persistent store, its `set` implementation must
honor `PresenceStore`'s `ttlSeconds` option—for Redis, that means using the
client's expiry option (for example, `EX`).

`memoryStore()` is useful for local development, but it is not persistent across
serverless cold starts. For production, implement `PresenceStore` with Redis,
Upstash, Vercel KV, Postgres, or the storage your portfolio already uses.

## Next.js Routes

```ts
// app/api/presence/route.ts
import { createPresenceGetHandler } from "portfolio-presence/next";
import { presence } from "@/lib/presence";

export const GET = createPresenceGetHandler(presence);
```

```ts
// app/api/presence/played/route.ts
import { createPlayedIngestHandler } from "portfolio-presence/next";
import { presence } from "@/lib/presence";

export const POST = createPlayedIngestHandler(presence, {
  secret: process.env.PRESENCE_INGEST_SECRET ?? ""
});
```

Set `PRESENCE_INGEST_SECRET` to a long random value on the server. If the
variable is missing or empty, every game POST returns `401`.

## Apple Music Shortcut

Use `listening: listeningEventSource({ store, sourceName: "apple-music" })` in
your existing sources. The [iPhone and Next.js setup guide](https://deveshsangwan.github.io/portfolio-presence/recipes/apple-music.html)
shows how to send `title` and `artist` to `/api/presence/listening` with a
bearer token and refresh a cached badge. No Last.fm or Apple developer keys
are needed. The badge shows **Listened to** because each run captures one
track and iOS may skip song changes.

## Game Shortcut Payload

Send a POST request when you open a game:

```http
POST /api/presence/played
Authorization: Bearer <PRESENCE_INGEST_SECRET>
Content-Type: application/json
```

```json
{
  "title": "MCOC",
  "platform": "ios",
  "url": "https://apps.apple.com/app/id1095691691",
  "occurredAt": "2026-06-13T10:30:00.000Z"
}
```

## Rendering

Server-side rendering is the simplest option:

```ts
const snapshot = await presence.getSnapshot();
```

Client-side rendering is available through the headless hook:

```tsx
"use client";

import { usePresence } from "portfolio-presence/react";

export function PresencePills() {
  const { snapshot } = usePresence("/api/presence");

  return snapshot?.cards.map((card) => (
    <a key={card.kind} href={card.href}>
      {card.label}: {card.title}
    </a>
  ));
}
```

## Snapshot Shape

```ts
{
  generatedAt: string,
  cards: [
    {
      kind: "building",
      label: "Building",
      title: "Investment Sync",
      href: "https://github.com/...",
      source: "github",
      updatedAt: "2026-06-13T10:00:00.000Z",
      stale: false
    }
  ],
  sources: {
    building: { status: "fresh", source: "github" },
    playing: { status: "fallback", source: "manual" },
    listening: { status: "fresh", source: "lastfm" }
  }
}
```

## Privacy Defaults

- GitHub can use public owner repos or an explicit repo allowlist.
- Private GitHub repos are skipped unless `allowPrivate: true` is set in allowlist mode.
- Private repo names are not exposed by default.
- Last.fm supports blocked artists and blocked tracks.
- WakaTime requires an explicit project allowlist and supports public aliases.
- WakaTime API keys must stay in server-only environment variables.
- Game and listening POSTs require a secret in the Next.js helpers.
- Public snapshots never include raw provider payloads.
- Provider failures use stale last-good data or fallbacks instead of breaking the page.

## V1 Scope

Included:

- GitHub source for recently building
- WakaTime source for allowlisted project activity
- Last.fm source for recently listening
- Recordable game and listening events for iOS Shortcuts
- Framework-neutral cache/store model
- Next.js App Router route helpers
- Optional React hook

Skipped for v1:

- Direct API integrations with Steam, Xbox, PlayStation, Discord, Spotify or Apple Music
- OAuth flows
- Realtime updates
- Dashboard/admin UI
- Styled React components
- Multi-user SaaS behavior
