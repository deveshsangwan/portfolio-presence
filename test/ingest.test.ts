import { describe, expect, it, vi } from "vitest";
import {
  definePresence,
  listeningEventSource,
  memoryStore,
  playedEventSource,
  PresenceError
} from "../src";
import { createListeningIngestHandler, createPlayedIngestHandler } from "../src/next";

function request(body: string) {
  return new Request("https://example.test", {
    body,
    headers: { authorization: "Bearer test" },
    method: "POST"
  });
}

describe.each([
  { event: "played", createHandler: createPlayedIngestHandler },
  { event: "listening", createHandler: createListeningIngestHandler }
])("$event ingestion", ({ createHandler }) => {
  it("rejects requests when a JavaScript client omits the secret", async () => {
    const options = { secret: "test" };
    Reflect.deleteProperty(options, "secret");
    const post = createHandler(definePresence({}), options);

    const response = await post(request("{}"));

    expect(response.status).toBe(401);
  });

  it("reports malformed JSON as a client error without echoing the body", async () => {
    const post = createHandler(definePresence({}), { secret: "test" });
    const response = await post(request("private data"));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: "invalid_request", message: "Invalid JSON." }
    });
  });

  it.each([
    new SyntaxError("private backend details"),
    new PresenceError("private backend details", { code: "store_error", status: 503 })
  ])("keeps storage failures and their diagnostics on the server (%s)", async (failure) => {
    const store = memoryStore();
    vi.spyOn(store, "set").mockRejectedValue(failure);

    const presence = definePresence({
      sources: {
        listening: listeningEventSource({ store }),
        playing: playedEventSource({ store })
      }
    });
    const post = createHandler(presence, { secret: "test" });

    const response = await post(request(JSON.stringify({ title: "Track", artist: "Artist" })));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: "internal_error", message: "Could not record event." }
    });
  });
});
