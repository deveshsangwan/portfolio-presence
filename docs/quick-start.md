# Quick Start

Install the package:

```sh
pnpm add portfolio-presence
```

Create a shared server-side presence module:

```ts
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
    playing: playedEventSource({ store }),
    listening: lastFmSource({
      username: process.env.LASTFM_USERNAME!,
      apiKey: process.env.LASTFM_API_KEY!
    })
  }
});
```

Expose a public snapshot route:

```ts
import { createPresenceGetHandler } from "portfolio-presence/next";
import { presence } from "@/lib/presence";

export const GET = createPresenceGetHandler(presence);
```

Set `PRESENCE_INGEST_SECRET` to a long random value on the server. The private
game route rejects all writes while this value is missing or empty.

```ts
import { createPlayedIngestHandler } from "portfolio-presence/next";
import { presence } from "@/lib/presence";

export const POST = createPlayedIngestHandler(presence, {
  secret: process.env.PRESENCE_INGEST_SECRET ?? ""
});
```

Render the snapshot however your portfolio wants:

```ts
const snapshot = await presence.getSnapshot();
```

To use WakaTime for the Building card, configure the shared server-side module
with an allowlisted WakaTime source:

```ts
import { definePresence, wakatimeSource } from "portfolio-presence";

export const presence = definePresence({
  sources: {
    building: wakatimeSource({
      apiKey: process.env.WAKATIME_API_KEY ?? "",
      projects: [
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

Keep `WAKATIME_API_KEY` on the server. Do not prefix it with `NEXT_PUBLIC_` or
send it to the browser.

`cache.ttlSeconds` is forwarded to the configured store. For Redis-backed
stores, make sure the store translates it to the client's expiry option. Add
`lastGoodTtlSeconds` when last-good recovery data should expire; omit it to
retain that data indefinitely. Only fresh source cards update recovery data,
and each card kind expires independently.
