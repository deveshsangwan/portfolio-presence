import { revalidatePath } from "next/cache";
import { createListeningIngestHandler } from "portfolio-presence/next";
import { presence } from "../../../../lib/presence";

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
