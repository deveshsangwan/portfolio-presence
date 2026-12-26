# Apple Music via iPhone Shortcuts

Show **Listened to** with the last song and artist sent from your iPhone.
The Shortcut reads the Music app and sends a small JSON request directly to
your site. It needs no Last.fm account, Apple Music API key or paid Apple
Developer membership. Each run can publish a song to anyone visiting your site.

## Connect the Next.js app

1. In the server module that defines your existing presence client, replace
   `sources.listening` with `listeningEventSource`. Keep your other sources and
   existing cache settings. Remove a hard-coded listening fallback if the badge
   should stay hidden until the first song arrives.
2. Use the same persistent [store](/storage) and snapshot key in the POST route,
   public GET route and page. The example below assumes you already have a
   `PresenceStore` adapter. The local demo in `examples/next-basic` uses
   process memory, which resets on restart and cannot share writes between
   serverless instances.
3. Set `PRESENCE_LISTENING_SECRET` to a long random value in server-only
   environment variables. Use a separate value from the game Shortcut. Keep it
   out of source control, URLs, client components and shared copies of the
   Shortcut. The example rejects all writes when the variable is missing.

```ts
// lib/presence.ts
import { definePresence, listeningEventSource } from "portfolio-presence";
import { store } from "./store";

export const presence = definePresence({
  cache: { store, ttlSeconds: 60 },
  sources: {
    // Keep your existing building and playing entries here.
    listening: listeningEventSource({ store, sourceName: "apple-music" })
  }
});
```

```ts
// app/api/presence/listening/route.ts
import { revalidatePath } from "next/cache";
import { createListeningIngestHandler } from "portfolio-presence/next";
import { presence } from "@/lib/presence";

const ingest = createListeningIngestHandler(presence, {
  secret: process.env.PRESENCE_LISTENING_SECRET ?? ""
});

export async function POST(request: Request) {
  const response = await ingest(request);

  if (response.ok) {
    revalidatePath("/");
  }

  return response;
}
```

### Refresh the badge

A successful write deletes the library's cached snapshot. The next
`presence.getSnapshot()` reads the recorded song. For a cached homepage,
[revalidatePath](https://nextjs.org/docs/app/api-reference/functions/revalidatePath)
marks the page for regeneration on its next visit. Change `"/"` to the route
that renders the badge. If a separate Next.js 16 cache wraps the snapshot
with a tag, call
[`revalidateTag("presence", { expire: 0 })`](https://nextjs.org/docs/app/api-reference/functions/revalidateTag)
from `next/cache` inside the same success branch, using your actual tag.

For a badge fetched by the browser, prevent a CDN from continuing to serve the
old snapshot after a write. The library still caches the snapshot in the store.

```ts
// app/api/presence/route.ts
import { createPresenceGetHandler } from "portfolio-presence/next";
import { presence } from "@/lib/presence";

export const GET = createPresenceGetHandler(presence, {
  cacheControl: "no-store"
});
```

An already open page needs to fetch again. Render the hook's current snapshot
so the title and artist update on mount, on focus and every minute while visible.

```tsx
"use client";

import type { PresenceSnapshot } from "portfolio-presence";
import { usePresence } from "portfolio-presence/react";

export function ListeningBadge({ initialSnapshot }: { initialSnapshot: PresenceSnapshot }) {
  const { snapshot } = usePresence("/api/presence", {
    initialSnapshot,
    refreshIntervalMs: 60_000,
    revalidateOnMount: true
  });

  const track = snapshot?.cards.find((card) => card.kind === "listening");

  if (!track) {
    return null;
  }

  return <span>{track.label} {track.title}{track.artist && ` by ${track.artist}`}</span>;
}
```

## Test the endpoint

With the example app running locally and the secret set in both the app and
your shell, try the following requests. The sample song will be visible in
that instance until you send a new one.

```sh
curl -i http://localhost:3000/api/presence/listening \
  -H "Authorization: Bearer $PRESENCE_LISTENING_SECRET" \
  -H "Content-Type: application/json" \
  --data '{"title":"Example Song","artist":"Example Artist"}'

curl http://localhost:3000/api/presence
```

Expect `201` with `ok: true`, then a `listening` card with both fields,
`label: "Listened to"` and `isNowPlaying: false`. A missing or wrong secret
returns `401`. Malformed JSON or a missing or blank title or artist returns
`400` and leaves the previous track in place.

## Build the Shortcut

Once the route is available over HTTPS, use the site's final URL directly.
For example, use `https://deveshsangwan.com/api/presence/listening` if that is
your canonical host. On the iPhone, `localhost` points to the phone.

1. In **Shortcuts**, tap **+** and name the Shortcut **Update Listened to**.
2. Add **Get Current Song** from Music. Add **If** with **Current Song
   has no value**, put **Stop This Shortcut** inside, then continue after
   **End If**.
3. Add **Get Details of Music**, choose **Name** and use **Current Song**
   as input. Rename the result **Song Title**.
4. Add another **Get Details of Music**, choose **Artist**, and explicitly
   select the original **Current Song** variable as input. Rename this result
   **Song Artist**. Repeat the empty-value guard for each text result.
5. Add **URL** with the HTTPS endpoint. Add **Get Contents of URL** and
   expand its options. Set **Method** to **POST**.
6. Under **Headers**, add `Authorization` with the value
   `Bearer <PRESENCE_LISTENING_SECRET>`. Replace the entire placeholder,
   including brackets, with your secret. Keep the space after `Bearer`.
   Set `Content-Type` to `application/json`.
7. Set **Request Body** to **JSON**. Add two **Text** fields. Set `title`
   to the **Song Title** variable and `artist` to **Song Artist**. Insert
   the variable tokens so Shortcuts escapes quotes and other special characters.
8. Play a track in Music, then run the Shortcut manually. Allow Music access
   and the connection to your site when prompted. Temporarily add **Show Result**
   to see the response. Check the public snapshot, then remove **Show Result**
   before enabling automatic runs.

Apple documents the [Music actions](https://support.apple.com/guide/shortcuts/apdc33e4f4da/ios)
and [sending JSON requests](https://support.apple.com/guide/shortcuts/apd58d46713f/ios).

## Choose when to run it

Start with a manual run from a widget or Siri after playback begins. For an
automatic sample, go to **Shortcuts → Automation → + → App**, choose **Music**
and **Is Closed**, select **Run Immediately** if offered, then select **Update
Listened to**. This runs when you switch away from Music, often just after
choosing a song. **Is Opened** or a Bluetooth connection can fire before
playback starts. A few **Time of Day** automations can sample longer sessions.
See Apple's [automation setup](https://support.apple.com/guide/shortcuts/add-automations-apdfbdbd7123/ios)
and [trigger descriptions](https://support.apple.com/guide/shortcuts/setting-triggers-apde31e9638b/ios).

Song changes alone have no dependable built-in trigger. If Music returns
nothing or the lookup fails, no POST runs and the last successful song stays
visible. A paused song can still be returned and sent again. Use manual runs
if you only want to share selected tracks. Before the first update the source
is empty and any configured listening fallback applies.

The server timestamps each update by default. You can include `album` as text
and `occurredAt` as an ISO date and time with seconds and a time zone, such as
`2026-06-13T10:00:00Z` or `2026-06-13T15:30:00+05:30`. Invalid calendar dates
and timestamps without a time zone return `400` and leave the last song intact.

Each successful POST replaces the last song. To expire it, configure
`listeningEventSource({ store, ttlSeconds })` and account for the separate
[snapshot and recovery TTLs](/storage).
