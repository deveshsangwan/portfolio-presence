# Next.js

The `/next` export provides App Router compatible route handlers.

```ts
import { createPresenceGetHandler } from "portfolio-presence/next";
import { presence } from "@/lib/presence";

export const GET = createPresenceGetHandler(presence);
```

```ts
import { revalidatePath } from "next/cache";
import { createPlayedIngestHandler } from "portfolio-presence/next";
import { presence } from "@/lib/presence";

const ingest = createPlayedIngestHandler(presence, {
  secret: process.env.PRESENCE_INGEST_SECRET ?? ""
});

export async function POST(request: Request) {
  const response = await ingest(request);

  if (response.ok) {
    revalidatePath("/");
  }

  return response;
}
```

Replace `"/"` with the path of the cached page that renders the card. A
successful write marks that page for regeneration on its next visit.

Both ingest handlers return `401` when the secret is missing or empty,
`400` for malformed JSON or invalid event fields, and a generic `500` for
unexpected recording failures. A custom client or store throwing its own
`PresenceError` also gets a generic `500`. Only built-in validation errors are
returned to the caller.

A `500` can occur after the event was saved if snapshot invalidation failed.
The example skips page revalidation on that response. Log storage diagnostics
in the server adapter, check the saved event before retrying, and refresh the
snapshot and page once the cache is available again.

See the [Apple Music Shortcut guide](/recipes/apple-music) for the authenticated
`/api/presence/listening` route, page revalidation and client refresh.

For server-rendered portfolio sections, import your shared `presence` object
directly in a server component and call `getSnapshot()`.
