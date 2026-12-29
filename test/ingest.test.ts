import { describe, expect, it, vi } from "vitest";
import {
  definePresence,
  listeningEventSource,
  memoryStore,
  playedEventSource,
  PresenceError,
  type PresenceStore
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
])("$event ingestion", ({ event, createHandler }) => {
  function handlerWithStore(store: PresenceStore, cache = store) {
    const presence = definePresence({
      cache: { store: cache },
      sources: {
        listening: listeningEventSource({ store }),
        playing: playedEventSource({ store })
      }
    });

    return createHandler(presence, { secret: "test" });
  }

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

  it("preserves public validation errors for invalid timestamps", async () => {
    const post = handlerWithStore(memoryStore());

    const response = await post(request(JSON.stringify({
      title: "Track",
      artist: "Artist",
      occurredAt: "not a timestamp"
    })));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: "invalid_timestamp", message: "Invalid timestamp." }
    });
  });

  it("reports a generic failure if invalidation fails after persistence", async () => {
    const store = memoryStore();
    const cache = memoryStore();
    vi.spyOn(cache, "set").mockRejectedValue(
      new PresenceError("cache permission denied", { code: "forbidden", status: 403 })
    );
    const post = handlerWithStore(store, cache);

    const response = await post(request(JSON.stringify({ title: "Track", artist: "Artist" })));

    const kind = event === "played" ? "playing" : "listening";
    expect(await store.get(`portfolio-presence:${kind}:last`)).toMatchObject({ title: "Track" });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: "internal_error", message: "Could not record event." }
    });
  });

  it.each([
    new SyntaxError("private backend details"),
    new PresenceError("Invalid timestamp.", { code: "invalid_timestamp", status: 400 }),
    new PresenceError("private backend details", { code: "store_denied", status: 403 }),
    new PresenceError("private backend details", { code: "store_error", status: 400 }),
    new PresenceError("private backend details", { code: "invalid_timestamp", status: 400 }),
    new PresenceError("private backend details", { code: "store_error", status: 503 })
  ])("keeps storage failures and their diagnostics on the server (%s)", async (failure) => {
    const store = memoryStore();
    vi.spyOn(store, "set").mockRejectedValue(failure);

    const post = handlerWithStore(store);

    const response = await post(request(JSON.stringify({ title: "Track", artist: "Artist" })));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: "internal_error", message: "Could not record event." }
    });
  });
});
