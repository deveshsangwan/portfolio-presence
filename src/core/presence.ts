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
import { assertFetch, isRecord, withoutUndefined } from "./utils";

const DEFAULT_CACHE_KEY = "portfolio-presence:snapshot";
const DEFAULT_LAST_GOOD_KEY = "portfolio-presence:snapshot:last-good";
const DEFAULT_CACHE_TTL_SECONDS = 60;
const PRESENCE_ORDER: PresenceKind[] = ["building", "playing", "listening"];

type Revisions = Partial<Record<PresenceKind, string | null>>;

// Keep storage identifiers off the cards we return to callers.
const recoveryIds = new WeakMap<PresenceCard, string>();

interface SnapshotCacheEntry {
  revisions?: Revisions;
  expiresAt: string;
  snapshot: PresenceSnapshot;
}

interface NormalizedCache {
  revisionKeys: Record<PresenceKind, string>;
  key: string;
  lastGoodKey: string;
  lastGoodTtlSeconds: number | undefined;
  store: PresenceStore;
  ttlSeconds: number;
}

interface NormalizedPresenceConfig {
  cache: NormalizedCache | undefined;
  fetch: FetchLike | undefined;
  logger: PresenceLogger | undefined;
  resolutionPlan: ResolutionPlan;
}

export function definePresence(config: PresenceConfig): Required<PresenceClient> {
  return new Presence(normalizePresenceConfig(config));
}

class Presence implements PresenceClient {
  private readonly cache: NormalizedCache | undefined;
  private readonly fetch: FetchLike | undefined;
  private readonly logger: PresenceLogger | undefined;
  private readonly resolutionPlan: ResolutionPlan;

  constructor(config: NormalizedPresenceConfig) {
    this.cache = config.cache;
    this.fetch = config.fetch;
    this.logger = config.logger;
    this.resolutionPlan = config.resolutionPlan;
  }

  async getSnapshot(options: GetPresenceSnapshotOptions = {}) {
    const now = options.now ?? new Date();
    const revisions = this.cache ? await readRevisions(this.cache) : {};

    if (this.cache?.lastGoodTtlSeconds === 0) {
      await this.clearLastGoodCards(revisions);
    }

    if (!options.bypassCache && this.cache?.ttlSeconds !== 0) {
      const cached = await this.readFreshCache(now, revisions);

      if (cached) {
        return cached;
      }
    }

    const lastGood = await this.readLastGoodCards(revisions);
    const snapshot = await resolvePresenceSnapshot(
      this.resolutionPlan,
      this.createContext(now),
      lastGood,
      (kind, retain) => {
        const previous = lastGood[kind];
        const retainedId = retain && previous ? recoveryIds.get(previous) : undefined;

        return this.invalidateSnapshot(kind, revisions, retainedId);
      }
    );

    await this.writeCache(snapshot, now, revisions);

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

  private async invalidateSnapshot(kind: PresenceKind, revisions?: Revisions, retainId?: string) {
    if (!this.cache) {
      return;
    }

    // A delayed write can land after deletion, even in another process.
    const { key, lastGoodKey, revisionKeys, store } = this.cache;
    const previous = await readRevision(store, revisionKeys[kind]);

    // Alternate two bounded slots so a late write cannot replace the next
    // recording's recovery. The full revision guards against later slot reuse.
    const nextSlot = previous?.startsWith("0:") ? "1" : "0";
    const canRetain = Boolean(retainId) && revisions?.[kind] === previous;
    const slot = canRetain ? previous?.[0] ?? "u" : nextSlot;
    const revision = `${slot}:${crypto.randomUUID()}:${canRetain ? retainId : ""}`;
    const retainedKey = canRetain ? createLastGoodKey(lastGoodKey, kind, previous) : null;

    await store.set(revisionKeys[kind], revision);

    await Promise.all([
      store.delete(key),
      ...recoveryKeysForKind(lastGoodKey, kind, true)
        .filter((candidate) => candidate !== retainedKey)
        .map((recoveryKey) => store.delete(recoveryKey))
    ]);

    if (revisions && revisions[kind] === previous) {
      revisions[kind] = revision;
    }
  }

  private createContext(now: Date): PresenceContext {
    return withoutUndefined({
      fetch: this.fetch ?? assertFetch(globalThis.fetch),
      logger: this.logger,
      now
    });
  }

  private async readFreshCache(now: Date, revisions: Revisions) {
    if (!this.cache) {
      return null;
    }

    const entry = await this.cache.store.get<SnapshotCacheEntry>(this.cache.key);

    if (!entry || !isPresenceSnapshot(entry.snapshot)) {
      return null;
    }

    if (
      (entry.revisions?.building ?? null) !== revisions.building ||
      (entry.revisions?.playing ?? null) !== revisions.playing ||
      (entry.revisions?.listening ?? null) !== revisions.listening
    ) {
      return null;
    }

    if (!(Date.parse(entry.expiresAt) > now.getTime())) {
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

  private async readLastGoodCards(revisions: Revisions): Promise<RecoveryCards> {
    if (!this.cache || this.cache.lastGoodTtlSeconds === 0) {
      return {};
    }

    const { lastGoodKey, store } = this.cache;
    const storedEntries = await Promise.all(
      this.resolutionPlan.map(async ({ kind }) => ({
        card: await store.get<unknown>(createLastGoodKey(lastGoodKey, kind, revisions[kind])),
        kind
      }))
    );

    const cards: Partial<Record<PresenceKind, PresenceCard>> = {};

    for (const { card: stored, kind } of storedEntries) {
      const card = readRecoveryCard(stored, revisions[kind]);

      if (isPresenceCard(card) && card.kind === kind) {
        if (isRecord(stored) && typeof stored.recoveryId === "string") {
          recoveryIds.set(card, stored.recoveryId);
        }

        cards[kind] = card;
      }
    }

    const legacySnapshot = await store.get<PresenceSnapshot>(lastGoodKey);

    if (!isPresenceSnapshot(legacySnapshot)) {
      return cards;
    }

    // The store cannot preserve a legacy entry's remaining TTL or atomically
    // migrate it without replacing a concurrent fresh write, so only read it.
    for (const { kind } of this.resolutionPlan) {
      if (cards[kind] || revisions[kind]) {
        continue;
      }

      const card = findFreshCard(legacySnapshot, kind);

      if (card) {
        cards[kind] = card;
      }
    }

    return cards;
  }

  private async clearLastGoodCards(revisions: Revisions) {
    if (!this.cache) {
      return;
    }

    const { lastGoodKey, store } = this.cache;

    await Promise.all([
      store.delete(lastGoodKey),
      ...this.resolutionPlan.map(({ kind }) => {
        const keys = recoveryKeysForKind(lastGoodKey, kind, Boolean(revisions[kind]));

        return Promise.all(keys.map((key) => store.delete(key)));
      })
    ]);
  }

  private async writeCache(snapshot: PresenceSnapshot, now: Date, revisions: Revisions) {
    if (!this.cache) {
      return;
    }

    const { key, lastGoodKey, lastGoodTtlSeconds, revisionKeys, store, ttlSeconds } = this.cache;

    await setStoreValue<SnapshotCacheEntry>(
      store,
      key,
      {
        expiresAt: snapshotExpiry(now, ttlSeconds).toISOString(),
        revisions,
        snapshot: structuredClone(snapshot)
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
      freshCards.map(async (fresh) => {
        const kind = fresh.kind;
        const revision = revisions[kind];
        const card = recoveryEntry(fresh, revision);
        const recoveryKey = createLastGoodKey(lastGoodKey, kind, revision);
        await setStoreValue(store, recoveryKey, structuredClone(card), lastGoodTtlSeconds);

        // A later recording may already be reusing this slot.
        const current = await readRevision(store, revisionKeys[kind]);

        if (createLastGoodKey(lastGoodKey, kind, current) !== recoveryKey) {
          await store.delete(recoveryKey);
        }
      })
    );
  }
}

function normalizePresenceConfig(config: PresenceConfig): NormalizedPresenceConfig {
  return Object.freeze({
    cache: normalizeCache(config.cache),
    fetch: config.fetch ? assertFetch(config.fetch) : undefined,
    logger: config.logger,
    resolutionPlan: normalizeResolutionPlan(config)
  });
}

async function readRevision(store: PresenceStore, key: string) {
  const value = (await store.get<unknown>(key)) ?? null;

  if (value !== null && typeof value !== "string") {
    throw new RangeError("A revision key overlaps another store entry.");
  }

  return value;
}

async function readRevisions({ revisionKeys, store }: NormalizedCache) {
  const [building, playing, listening] = await Promise.all([
    readRevision(store, revisionKeys.building),
    readRevision(store, revisionKeys.playing),
    readRevision(store, revisionKeys.listening)
  ]);

  return { building, playing, listening };
}

function createLastGoodKey(baseKey: string, kind: PresenceKind, revision?: string | null) {
  const key = `${baseKey}:${kind}`;

  if (!revision || revision.startsWith("u:")) {
    return key;
  }

  return revision.startsWith("1:") ? `${key}:1` : `${key}:0`;
}

function recoveryKeysForKind(baseKey: string, kind: PresenceKind, includeSlots: boolean) {
  const key = createLastGoodKey(baseKey, kind);

  return includeSlots ? [key, `${key}:0`, `${key}:1`] : [key];
}

function recoveryEntry(card: PresenceCard, revision?: string | null) {
  if (card.kind === "building" && (card.repo || revision)) {
    return { revision, card, recoveryId: crypto.randomUUID() };
  }

  return revision ? { revision, card } : card;
}

function readRecoveryCard(stored: unknown, revision?: string | null) {
  if (!isRecord(stored) || !("card" in stored)) {
    return revision ? null : stored;
  }

  // A private repo can share an allowlist with an unrelated public card.
  // Only retain that exact entry, without renewing its original store TTL.
  const retainedId = revision?.split(":")[2];
  const retained = retainedId && retainedId === stored.recoveryId;

  return stored.revision === revision || retained ? stored.card : null;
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
    building: `${key}:revision:building`,
    playing: `${key}:revision:playing`,
    listening: `${key}:revision:listening`
  };
  const recoveryKeys = [
    lastGoodKey,
    ...PRESENCE_ORDER.flatMap((kind) => recoveryKeysForKind(lastGoodKey, kind, true))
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
