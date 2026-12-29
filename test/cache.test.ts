import { describe, expect, it } from "vitest";
import {
  definePresence,
  githubSource,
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

  it("rejects an older revision after its recovery slot is reused", async () => {
    const store = memoryStore();
    const playing = playedEventSource({ store });
    const writer = definePresence({ cache: { store }, sources: { playing } });
    const key = "portfolio-presence:snapshot:last-good:playing:0";

    await writer.recordPlayed({ title: "Old" });
    await writer.getSnapshot();
    const delayed = await store.get(key);

    expect(delayed).toMatchObject({ card: { title: "Old" } });
    await writer.recordPlayed({ title: "Middle" });
    await writer.recordPlayed({ title: "New" });
    await writer.getSnapshot();
    expect(await store.get(key)).toMatchObject({ card: { title: "New" } });
    await store.set(key, delayed);

    const offline = definePresence({
      cache: { store },
      sources: {
        playing: { ...playing, async getCard() { throw new Error("offline"); } }
      }
    });

    expect((await offline.getSnapshot({ bypassCache: true })).cards).toEqual([]);
    expect((await writer.getSnapshot({ bypassCache: true })).cards[0]?.title).toBe("New");
  });

  it("clears superseded recovery after two writers advance the same revision", async () => {
    const store = memoryStore();
    const playing = playedEventSource({ store });
    const recoveryKeys = new Set<string>();
    const tracked: PresenceStore = {
      ...store,
      async set(key, value, options) {
        if (key.includes(":last-good:playing")) {
          recoveryKeys.add(key);
        }

        await store.set(key, value, options);
      }
    };
    let resume = () => {};
    let notify = () => {};
    const paused = new Promise<void>((resolve) => { notify = resolve; });
    const gate = new Promise<void>((resolve) => { resume = resolve; });
    const slow: PresenceStore = {
      ...tracked,
      async set(key, value, options) {
        if (key.endsWith(":revision:playing")) {
          notify();
          await gate;
        }

        await tracked.set(key, value, options);
      }
    };
    const first = definePresence({ cache: { store: slow }, sources: { playing } });
    const second = definePresence({ cache: { store: tracked }, sources: { playing } });

    const recording = first.recordPlayed({ title: "First" });
    await paused;
    await second.recordPlayed({ title: "Second" });
    expect((await second.getSnapshot()).cards[0]?.title).toBe("Second");
    resume();
    await recording;

    expect(recoveryKeys.size).toBeGreaterThan(0);

    for (const key of recoveryKeys) {
      expect(await store.get(key)).toBeNull();
    }

    expect((await first.getSnapshot()).cards[0]?.title).toBe("Second");
    await definePresence({ cache: { store, lastGoodTtlSeconds: 0 } }).getSnapshot();

    for (const key of recoveryKeys) {
      expect(await store.get(key)).toBeNull();
    }
  });

  it("caches and recovers custom cards with explicitly undefined optional fields", async () => {
    let calls = 0;
    const client = definePresence({
      sources: {
        building: {
          kind: "building",
          source: "custom",
          async getCard() {
            if (++calls > 1) {
              throw new Error("Offline");
            }

            const card = { kind: "building" as const, source: "custom", title: "App", label: "Building" };
            Reflect.set(card, "description", undefined);
            Reflect.set(card, "metadata", undefined);

            return card;
          }
        }
      }
    });

    const first = await client.getSnapshot();

    expect(await client.getSnapshot()).toEqual(first);
    expect(calls).toBe(1);
    expect((await client.getSnapshot({ bypassCache: true })).cards[0]).toMatchObject({
      title: "App", stale: true
    });
  });

  it.each(["app", "other"])("only revokes recovery for the repo that became private (%s)", async (hidden) => {
    let phase = "initial";
    const store = memoryStore();
    const client = () => definePresence({
      cache: { store },
      sources: {
        building: githubSource({
          username: "owner",
          repos: ["app", "other"],
          fetch: async (url) => {
            if (phase === "initial" && String(url).endsWith("/app")) {
              return Response.json({ private: false, description: "Project details" });
            }

            if (phase === "restricted" && String(url).endsWith(`/${hidden}`)) {
              return Response.json({ private: true });
            }

            return new Response(null, { status: 503 });
          }
        })
      }
    });

    const first = await client().getSnapshot();
    expect(first.cards[0]?.title).toBe("App");
    const allowed = hidden === "app" ? [] : [{ ...first.cards[0], stale: true }];

    phase = "restricted";
    expect((await client().getSnapshot({ bypassCache: true })).cards).toEqual(allowed);

    phase = "offline";
    expect((await client().getSnapshot({ bypassCache: true })).cards).toEqual(allowed);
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
