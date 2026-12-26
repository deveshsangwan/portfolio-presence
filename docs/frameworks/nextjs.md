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
unexpected recording failures. Log storage diagnostics in your server adapter.

See the [Apple Music Shortcut guide](/recipes/apple-music) for the authenticated
`/api/presence/listening` route, page revalidation and client refresh.

For server-rendered portfolio sections, import your shared `presence` object
directly in a server component and call `getSnapshot()`.
