import { describe, expect, it } from "vitest";
import {
  definePresence,
  lastFmSource,
  memoryStore,
  playedEventSource,
  type PresenceStore
} from "../src";

describe("snapshot consistency", () => {
  it.each(["artist", "track"])("rechecks the %s blocklist on cache hits and recovery", async (field) => {
    const store = memoryStore();
    let offline = false;

    function client(blocked: boolean) {
      return definePresence({
        cache: { store },
        sources: {
          listening: lastFmSource({
            apiKey: "test",
            username: "test",
            blockedArtists: blocked && field === "artist" ? ["ARTIST"] : [],
            blockedTracks: blocked && field === "track" ? ["SONG"] : [],
            fetch: async () => offline
              ? new Response(null, { status: 503 })
              : Response.json({ recenttracks: { track: { name: "Song", artist: { "#text": "Artist" } } } })
          })
        }
      });
    }

    const original = await client(false).getSnapshot();
    expect(original.cards[0]?.title).toBe("Song");

    const restricted = client(true);
    expect((await restricted.getSnapshot()).cards).toEqual([]);

    offline = true;
    expect((await restricted.getSnapshot({ bypassCache: true })).cards).toEqual([]);

    await store.delete("portfolio-presence:snapshot:last-good:listening");
    await store.set("portfolio-presence:snapshot:last-good", original);
    expect((await restricted.getSnapshot({ bypassCache: true })).cards).toEqual([]);
  });

  it.each(["snapshot", "recovery"])("isolates a delayed %s write after another client records", async (layer) => {
    const store = memoryStore();
    const playing = playedEventSource({ store });
    const writer = definePresence({ cache: { store }, sources: { playing } });
    await writer.recordPlayed({ title: "Old" });

    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let notify = () => {};
    const writing = new Promise<void>((resolve) => { notify = resolve; });
    const slowStore: PresenceStore = {
      ...store,
      async set(key, value, options) {
        const isTarget = layer === "snapshot"
          ? key === "portfolio-presence:snapshot"
          : key.startsWith("portfolio-presence:snapshot:last-good:playing:");

        if (isTarget) {
          notify();
          await gate;
        }

        await store.set(key, value, options);
      }
    };

    const reader = definePresence({ cache: { store: slowStore }, sources: { playing } });
    const oldRequest = reader.getSnapshot();
    await writing;
    await writer.recordPlayed({ title: "New" });
    expect((await writer.getSnapshot()).cards[0]?.title).toBe("New");
    release();
    expect((await oldRequest).cards[0]?.title).toBe("Old");

    if (layer === "snapshot") {
      expect((await writer.getSnapshot()).cards[0]?.title).toBe("New");
    }

    const offline = definePresence({
      cache: { store },
      sources: {
        playing: { ...playing, async getCard() { throw new Error("offline"); } }
      }
    });
    expect((await offline.getSnapshot({ bypassCache: true })).cards[0]?.title).toBe("New");
    expect((await writer.getSnapshot({ bypassCache: true })).cards[0]?.title).toBe("New");
  });

  it("isolates returned cards and nested metadata from the cache and recovery", async () => {
    const store = memoryStore();
    const playing = playedEventSource({ store });
    const client = definePresence({ cache: { store }, sources: { playing } });
    await client.recordPlayed({ title: "Game", metadata: { level: 1 } });

    for (const attempt of [1, 2]) {
      const card = (await client.getSnapshot()).cards[0];

      if (!card?.metadata) {
        throw new Error("Missing game metadata");
      }

      expect(card.metadata.level).toBe(1);
      card.metadata.level = attempt + 1;
    }

    const offline = definePresence({
      cache: { store },
      sources: {
        playing: { ...playing, async getCard() { throw new Error("offline"); } }
      }
    });
    const snapshot = await offline.getSnapshot({ bypassCache: true });
    expect(snapshot.cards[0]).toMatchObject({ metadata: { level: 1 }, stale: true });
    const fresh = await client.getSnapshot({ bypassCache: true });
    expect(fresh.cards[0]?.metadata?.level).toBe(1);
  });

  it("bypasses and deletes an existing snapshot when TTL becomes zero", async () => {
    const store = memoryStore();
    await definePresence({ cache: { store }, fallbacks: { building: { title: "Old" } } }).getSnapshot();

    const uncached = definePresence({ cache: { store, ttlSeconds: 0 } });
    expect((await uncached.getSnapshot()).cards).toEqual([]);
    expect(await store.get("portfolio-presence:snapshot")).toBeNull();
  });

  it("ignores malformed cards persisted before provider validation", async () => {
    const store = memoryStore();
    await store.set("portfolio-presence:snapshot:last-good:listening", {
      kind: "listening", label: "Song", title: "Song", source: "lastfm", album: { secret: true }
    });

    const presence = definePresence({
      cache: { store },
      sources: {
        listening: lastFmSource({
          username: "test", apiKey: "test", fetch: async () => new Response(null, { status: 503 })
        })
      }
    });
    expect((await presence.getSnapshot()).cards).toEqual([]);
  });

  it("rejects a snapshot TTL outside the date range during configuration", () => {
    expect(() => definePresence({ cache: { ttlSeconds: Number.MAX_VALUE } })).toThrow(/ttlSeconds/);
  });
});
