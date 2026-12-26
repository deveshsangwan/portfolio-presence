import { PresenceError } from "./errors";
import {
  normalizeResolutionPlan,
  resolvePresenceSnapshot,
  type RecoveryCards,
  type ResolutionPlan
} from "./resolution";
import { isPresenceCard, isPresenceSnapshot } from "./snapshot";
import { assertValidTtlSeconds, memoryStore, setStoreValue } from "./store";
import type {
  FetchLike,
  GetPresenceSnapshotOptions,
  ListeningInput,
  PlayedInput,
  PresenceCacheOptions,
  PresenceCard,
  PresenceClient,
  PresenceConfig,
  PresenceContext,
  PresenceKind,
  PresenceLogger,
  PresenceSnapshot,
  PresenceSource,
  PresenceStore,
  RecordableListeningSource,
  RecordablePlayingSource
} from "./types";
import { assertFetch, withoutUndefined } from "./utils";

const DEFAULT_CACHE_KEY = "portfolio-presence:snapshot";
const DEFAULT_LAST_GOOD_KEY = "portfolio-presence:snapshot:last-good";
const DEFAULT_CACHE_TTL_SECONDS = 60;
const PRESENCE_ORDER: PresenceKind[] = ["building", "playing", "listening"];

type EventKind = "playing" | "listening";
type Revisions = Partial<Record<PresenceKind, string | null>>;

interface SnapshotCacheEntry {
  revisions?: Revisions;
  expiresAt: string;
  snapshot: PresenceSnapshot;
}

interface NormalizedCache {
  revisionKeys: Record<EventKind, string>;
  key: string;
  lastGoodKey: string;
  lastGoodTtlSeconds: number | undefined;
  store: PresenceStore;
  ttlSeconds: number;
}

export function definePresence(config: PresenceConfig): Required<PresenceClient> {
  return new Presence(config);
}

class Presence implements PresenceClient {
  private readonly cache: NormalizedCache | undefined;
  private readonly fetch: FetchLike | undefined;
  private readonly logger: PresenceLogger | undefined;
  private readonly resolutionPlan: ResolutionPlan;

  constructor(config: PresenceConfig) {
    this.cache = normalizeCache(config.cache);
    this.fetch = config.fetch ? assertFetch(config.fetch) : undefined;
    this.logger = config.logger;
    this.resolutionPlan = normalizeResolutionPlan(config);
  }

  async getSnapshot(options: GetPresenceSnapshotOptions = {}) {
    const now = options.now ?? new Date();
    const cache = this.cache;

    const revisions = cache ? await readRevisions(cache) : {};

    if (cache?.lastGoodTtlSeconds === 0) {
      await this.clearLastGoodCards(cache, revisions);
    }

    if (cache && cache.ttlSeconds !== 0 && !options.bypassCache) {
      const cached = await this.readFreshCache(cache, now, revisions);

      if (cached) {
        return cached;
      }
    }

    const lastGood = cache && cache.lastGoodTtlSeconds !== 0
      ? await this.readLastGoodCards(cache, revisions)
      : {};
    const snapshot = await resolvePresenceSnapshot(
      this.resolutionPlan,
      this.createContext(now),
      lastGood
    );

    if (cache) {
      await this.writeCache(cache, structuredClone(snapshot), now, revisions);
    }

    return structuredClone(snapshot);
  }

  async recordPlayed(input: PlayedInput, options: { now?: Date } = {}) {
    const source = this.resolutionPlan[1].source;

    if (!isRecordableSource(source) || source.kind !== "playing") {
      throw new PresenceError("The playing source does not support recording.", {
        code: "recording_not_supported",
        status: 400
      });
    }

    const card = await source.record(
      input,
      this.createContext(options.now ?? new Date())
    );

    await this.invalidateSnapshot("playing");

    return structuredClone(card);
  }

  async recordListening(input: ListeningInput, options: { now?: Date } = {}) {
    const source = this.resolutionPlan[2].source;

    if (!isRecordableSource(source) || source.kind !== "listening") {
      throw new PresenceError("The listening source does not support recording.", {
        code: "recording_not_supported",
        status: 400
      });
    }

    const card = await source.record(
      input,
      this.createContext(options.now ?? new Date())
    );

    await this.invalidateSnapshot("listening");

    return structuredClone(card);
  }

  private async invalidateSnapshot(kind: EventKind) {
    if (!this.cache) {
      return;
    }

    // A delayed write can land after deletion, even in another process.
    const { key, lastGoodKey, revisionKeys, store } = this.cache;
    const previous = await readRevision(store, revisionKeys[kind]);
    await store.set(revisionKeys[kind], crypto.randomUUID());

    await Promise.all([
      store.delete(key),
      store.delete(createLastGoodKey(lastGoodKey, kind, previous))
    ]);
  }

  private createContext(now: Date): PresenceContext {
    return withoutUndefined({
      fetch: this.fetch ?? assertFetch(globalThis.fetch),
      logger: this.logger,
      now
    });
  }

  private async readFreshCache(cache: NormalizedCache, now: Date, revisions: Revisions) {
    const entry = await cache.store.get<SnapshotCacheEntry>(cache.key);

    if (!entry || !isPresenceSnapshot(entry.snapshot)) {
      return null;
    }

    if (
      (entry.revisions?.playing ?? null) !== revisions.playing ||
      (entry.revisions?.listening ?? null) !== revisions.listening
    ) {
      return null;
    }

    const expiresAt = Date.parse(entry.expiresAt);

    if (Number.isNaN(expiresAt) || expiresAt <= now.getTime()) {
      return null;
    }

    for (const card of entry.snapshot.cards) {
      if (entry.snapshot.sources[card.kind].status === "fallback") {
        continue;
      }

      const source = this.resolutionPlan.find((item) => item.kind === card.kind)?.source;

      if (source?.allowsCachedCard && !source.allowsCachedCard(card)) {
        return null;
      }
    }

    return structuredClone(entry.snapshot);
  }

  private async readLastGoodCards(cache: NormalizedCache, revisions: Revisions): Promise<RecoveryCards> {
    const { lastGoodKey, store } = cache;
    const storedEntries = await Promise.all(
      this.resolutionPlan.map(async ({ kind }) => ({
        card: await store.get<unknown>(createLastGoodKey(lastGoodKey, kind, revisions[kind])),
        kind
      }))
    );

    // The store cannot preserve a legacy entry's remaining TTL or atomically
    // migrate it without replacing a concurrent fresh write, so only read it.
    const legacy = await store.get<unknown>(lastGoodKey);
    const legacySnapshot = isPresenceSnapshot(legacy) ? legacy : null;
    const cards: Partial<Record<PresenceKind, PresenceCard>> = {};

    for (const { card, kind } of storedEntries) {
      if (isPresenceCard(card) && card.kind === kind) {
        cards[kind] = card;
        continue;
      }

      if (!revisions[kind] && legacySnapshot) {
        const recovered = findFreshCard(legacySnapshot, kind);

        if (recovered) {
          cards[kind] = recovered;
        }
      }
    }

    return cards;
  }

  private async clearLastGoodCards({ lastGoodKey, store }: NormalizedCache, revisions: Revisions) {
    await Promise.all([
      store.delete(lastGoodKey),
      ...this.resolutionPlan.map(({ kind }) => {
        return store.delete(createLastGoodKey(lastGoodKey, kind, revisions[kind]));
      })
    ]);
  }

  private async writeCache(
    cache: NormalizedCache,
    snapshot: PresenceSnapshot,
    now: Date,
    revisions: Revisions
  ) {
    const { key, lastGoodKey, lastGoodTtlSeconds, revisionKeys, store, ttlSeconds } = cache;

    await setStoreValue<SnapshotCacheEntry>(
      store,
      key,
      {
        expiresAt: snapshotExpiry(now, ttlSeconds).toISOString(),
        revisions,
        snapshot
      },
      ttlSeconds
    );

    if (lastGoodTtlSeconds === 0) {
      return;
    }

    const freshCards = snapshot.cards.filter(
      (card) => snapshot.sources[card.kind].status === "fresh"
    );

    await Promise.all(
      freshCards.map(async (card) => {
        const kind = card.kind;
        const revision = revisions[kind];
        const recoveryKey = createLastGoodKey(lastGoodKey, kind, revision);
        await setStoreValue(store, recoveryKey, card, lastGoodTtlSeconds);

        // Retire a superseded write without deleting a newer recording's recovery.
        if (kind !== "building" && (await readRevision(store, revisionKeys[kind])) !== revision) {
          await store.delete(recoveryKey);
        }
      })
    );
  }
}

async function readRevision(store: PresenceStore, key: string) {
  const value = await store.get<unknown>(key);

  if (value !== null && typeof value !== "string") {
    throw new RangeError("An event revision key overlaps another store entry.");
  }

  return value;
}

async function readRevisions({ revisionKeys, store }: NormalizedCache) {
  const [playing, listening] = await Promise.all([
    readRevision(store, revisionKeys.playing),
    readRevision(store, revisionKeys.listening)
  ]);

  return { playing, listening };
}

function createLastGoodKey(baseKey: string, kind: PresenceKind, revision?: string | null) {
  return revision ? `${baseKey}:${kind}:${revision}` : `${baseKey}:${kind}`;
}

function findFreshCard(snapshot: PresenceSnapshot, kind: PresenceKind) {
  if (snapshot.sources[kind].status !== "fresh") {
    return null;
  }

  return snapshot.cards.find((card) => card.kind === kind) ?? null;
}

function isRecordableSource(
  source: PresenceSource | null
): source is RecordablePlayingSource | RecordableListeningSource {
  if (!source || !("record" in source)) {
    return false;
  }

  return typeof source.record === "function";
}

function normalizeCache(
  cache: false | PresenceCacheOptions | undefined
): NormalizedCache | undefined {
  if (cache === false) {
    return undefined;
  }

  const key = cache?.key ?? DEFAULT_CACHE_KEY;
  const lastGoodKey = cache?.lastGoodKey ?? DEFAULT_LAST_GOOD_KEY;
  const ttlSeconds = cache?.ttlSeconds ?? DEFAULT_CACHE_TTL_SECONDS;
  const lastGoodTtlSeconds = cache?.lastGoodTtlSeconds;
  const revisionKeys = {
    playing: `${key}:revision:playing`,
    listening: `${key}:revision:listening`
  };
  const recoveryKeys = [
    lastGoodKey,
    ...PRESENCE_ORDER.map((kind) => createLastGoodKey(lastGoodKey, kind))
  ];

  if ([key, ...Object.values(revisionKeys)].some((candidate) => recoveryKeys.includes(candidate))) {
    throw new RangeError("Snapshot cache key must not overlap last-good recovery keys.");
  }

  assertValidTtlSeconds(ttlSeconds);
  assertValidTtlSeconds(lastGoodTtlSeconds);
  snapshotExpiry(new Date(), ttlSeconds);

  return {
    key,
    lastGoodKey,
    lastGoodTtlSeconds,
    revisionKeys,
    store: cache?.store ?? memoryStore(),
    ttlSeconds
  };
}

function snapshotExpiry(now: Date, ttlSeconds: number) {
  const expiry = new Date(now.getTime() + ttlSeconds * 1000);

  if (Number.isNaN(expiry.getTime())) {
    throw new RangeError("ttlSeconds must produce a representable snapshot expiry.");
  }

  return expiry;
}
