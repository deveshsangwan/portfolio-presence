import { describe, expect, it, vi } from "vitest";
import {
  definePresence,
  lastFmSource,
  listeningEventSource,
  memoryStore,
  playedEventSource
} from "../src";
import { createListeningIngestHandler, createPresenceGetHandler } from "../src/next";

const track = { artist: "Example Artist", title: "First Song" };
const now = new Date("2026-06-13T10:00:00Z");

function request(body: string, headers: HeadersInit = { authorization: "Bearer test-secret" }) {
  return new Request("https://example.test/api/presence/listening", {
    body,
    headers,
    method: "POST"
  });
}

describe("listening events", () => {
  it("records a recent track using server time and exposes only public fields", async () => {
    const store = memoryStore();
    const presence = definePresence({
      cache: false,
      sources: { listening: listeningEventSource({ store }) }
    });

    expect((await presence.getSnapshot()).sources.listening.status).toBe("empty");

    const card = await presence.recordListening(
      { album: "  Record ", artist: " Example Artist ", title: " First Song " },
      { now }
    );

    expect(card).toEqual({
      ...track,
      album: "Record",
      isNowPlaying: false,
      kind: "listening",
      label: "Listened to",
      source: "shortcut",
      updatedAt: now.toISOString()
    });
    expect((await presence.getSnapshot()).cards).toEqual([{ ...card, stale: false }]);
  });

  it("uses a separate key, supports expiry and clears an earlier event at zero TTL", async () => {
    const store = memoryStore();
    const set = vi.spyOn(store, "set");
    const options = { key: "track", store };
    const context = { fetch, now };
    const source = listeningEventSource({ ...options, ttlSeconds: 300 });
    const card = await source.record(track, context);

    expect(set).toHaveBeenCalledWith("track", card, { ttlSeconds: 300 });

    await listeningEventSource({ ...options, ttlSeconds: 0 }).record(track, context);

    expect(await source.getCard(context)).toBeNull();
    await expect(
      listeningEventSource({ store, ttlSeconds: -1 }).record(track, context)
    ).rejects.toThrow(RangeError);
  });

  it("accepts Date objects and checks the calendar for direct writes", async () => {
    const source = listeningEventSource({ store: memoryStore() });
    const context = { fetch, now };
    const occurredAt = new Date("2024-02-29T10:00:00Z");

    await expect(source.record({ ...track, occurredAt }, context)).resolves.toMatchObject({
      updatedAt: occurredAt.toISOString()
    });
    await expect(
      source.record({ ...track, occurredAt: "2025-02-29T10:00:00Z" }, context)
    ).rejects.toMatchObject({ code: "invalid_timestamp", status: 400 });
  });

  it("leaves Last.fm read-only", async () => {
    const presence = definePresence({
      sources: { listening: lastFmSource({ apiKey: "test", username: "example" }) }
    });

    await expect(presence.recordListening(track)).rejects.toMatchObject({
      code: "recording_not_supported",
      status: 400
    });
  });
});

describe("listening POST", () => {
  it("rejects impossible dates before calling a custom client", async () => {
    const client = definePresence({});
    const record = vi.spyOn(client, "recordListening");
    const post = createListeningIngestHandler(client, { secret: "test-secret" });

    const response = await post(request(JSON.stringify({
      ...track,
      occurredAt: "2026-02-30T12:00:00Z"
    })));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_timestamp" } });
    expect(record).not.toHaveBeenCalled();
  });

  it("replaces a cached track across clients and keeps the recorded game", async () => {
    const store = memoryStore();
    const config = {
      cache: { store, key: "shared-snapshot", ttlSeconds: 3600 },
      sources: {
        listening: listeningEventSource({ store, sourceName: "apple-music" }),
        playing: playedEventSource({ store })
      }
    };
    const writer = definePresence(config);
    const GET = createPresenceGetHandler(definePresence(config));
    const POST = createListeningIngestHandler(writer, { secret: ["old", "test-secret"] });

    await writer.recordPlayed({ title: "MCOC" });
    await writer.recordListening(track);
    await expect((await GET()).json()).resolves.toMatchObject({
      cards: [{ title: "MCOC" }, track]
    });

    const response = await POST(request(JSON.stringify({
      ...track,
      title: "Second Song",
      occurredAt: "2026-06-13T15:30:00+05:30",
      source: "spoof",
      isNowPlaying: true,
      metadata: { private: true }
    })));

    const card = {
      artist: track.artist,
      isNowPlaying: false,
      kind: "listening",
      label: "Listened to",
      source: "apple-music",
      title: "Second Song",
      updatedAt: now.toISOString()
    };

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ card, ok: true });
    expect(await (await GET()).json()).toMatchObject({
      cards: [{ kind: "playing", title: "MCOC" }, card],
      sources: { listening: { status: "fresh" } }
    });
  });

  it("reports unsupported recording for clients without a listening method", async () => {
    const presence = definePresence({});
    const client = {
      getSnapshot: () => presence.getSnapshot(),
      recordPlayed: presence.recordPlayed.bind(presence)
    };

    const POST = createListeningIngestHandler(client, { secret: "test-secret" });
    const response = await POST(request(JSON.stringify(track)));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "recording_not_supported" } });
  });

  it("authenticates before parsing, supports a custom header and fails closed", async () => {
    const store = memoryStore();
    const presence = definePresence({ sources: { listening: listeningEventSource({ store }) } });
    const POST = createListeningIngestHandler(presence, {
      headerName: "x-shortcut",
      secret: "test-secret"
    });
    const disabled = createListeningIngestHandler(presence, { secret: "" });

    expect((await POST(request("{", {}))).status).toBe(401);
    expect((await POST(request("{", { authorization: "Bearer wrong" }))).status).toBe(401);
    expect((await disabled(request(JSON.stringify(track)))).status).toBe(401);
    expect((await presence.getSnapshot()).cards).toEqual([]);

    const response = await POST(request(JSON.stringify(track), { "x-shortcut": "test-secret" }));

    expect(response.status).toBe(201);
  });

  it.each([
    "{",
    "null",
    "[]",
    "{}",
    JSON.stringify({ title: track.title }),
    JSON.stringify({ ...track, title: "   " }),
    JSON.stringify({ ...track, artist: "" }),
    JSON.stringify({ ...track, artist: 42 }),
    JSON.stringify({ ...track, album: ["album"] }),
    JSON.stringify({ ...track, occurredAt: null }),
    JSON.stringify({ ...track, occurredAt: "invalid" }),
    JSON.stringify({ ...track, occurredAt: "0" }),
    JSON.stringify({ ...track, occurredAt: "2026-02-30T12:00:00Z" }),
    JSON.stringify({ ...track, occurredAt: "2026-06-13T12:00:00" })
  ])("rejects invalid JSON or song fields without losing the last track (%s)", async (body) => {
    const store = memoryStore();
    const presence = definePresence({ sources: { listening: listeningEventSource({ store }) } });
    const POST = createListeningIngestHandler(presence, { secret: "test-secret" });

    await presence.recordListening(track, { now });
    const response = await POST(request(body));

    expect(response.status).toBe(400);
    expect((await presence.getSnapshot()).cards).toMatchObject([
      { ...track, updatedAt: now.toISOString() }
    ]);
  });
});
