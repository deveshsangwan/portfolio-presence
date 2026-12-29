import { revalidatePath } from "next/cache";
import { createPlayedIngestHandler } from "portfolio-presence/next";
import { presence } from "../../../../lib/presence";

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
