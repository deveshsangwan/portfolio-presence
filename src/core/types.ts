export type ISODateString = string;

export type PresenceKind = "building" | "playing" | "listening";

export type PresenceSourceStatus =
  | "fresh"
  | "fallback"
  | "stale"
  | "empty"
  | "disabled"
  | "error";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonRecord = { [key: string]: JsonValue };

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export interface PresenceLogger {
  debug?: (message: string, metadata?: JsonRecord) => void;
  error?: (message: string, metadata?: JsonRecord) => void;
  warn?: (message: string, metadata?: JsonRecord) => void;
}

export interface PresenceCardBase<KKind extends PresenceKind> {
  kind: KKind;
  label: string;
  title: string;
  source: string;
  href?: string;
  metadata?: JsonRecord;
  stale?: boolean;
  updatedAt?: ISODateString;
}

export interface BuildingPresenceCard extends PresenceCardBase<"building"> {
  description?: string;
  repo?: string;
}

export interface PlayingPresenceCard extends PresenceCardBase<"playing"> {
  device?: string;
  platform?: string;
}

export interface ListeningPresenceCard extends PresenceCardBase<"listening"> {
  album?: string;
  artist?: string;
  image?: string;
  isNowPlaying?: boolean;
}

export type PresenceCard =
  | BuildingPresenceCard
  | PlayingPresenceCard
  | ListeningPresenceCard;

export interface PresenceSourceState {
  source?: string;
  status: PresenceSourceStatus;
  updatedAt?: ISODateString;
}

export interface PresenceSnapshot {
  cards: PresenceCard[];
  generatedAt: ISODateString;
  sources: Record<PresenceKind, PresenceSourceState>;
}

export interface PresenceContext {
  /** Retire this source's last-good card if it is no longer safe to publish. */
  revokeRecovery?: (matches: (card: PresenceCard) => boolean) => void;
  fetch: FetchLike;
  logger?: PresenceLogger;
  now: Date;
}

export interface PresenceSource<TCard extends PresenceCard = PresenceCard> {
  kind: TCard["kind"];
  source: string;
  /** Recheck a cached or recovered card against the current source policy. */
  allowsCachedCard?: (card: PresenceCard) => boolean;
  getCard: (context: PresenceContext) => Promise<TCard | null>;
}

export interface ListeningInput {
  album?: string;
  artist: string;
  occurredAt?: Date | string;
  title: string;
}

export interface RecordableListeningSource
  extends PresenceSource<ListeningPresenceCard> {
  record: (
    input: ListeningInput,
    context: PresenceContext
  ) => Promise<ListeningPresenceCard>;
}

export interface PlayedInput {
  device?: string;
  href?: string;
  metadata?: JsonRecord;
  occurredAt?: Date | string;
  platform?: string;
  source?: string;
  title: string;
  url?: string;
}

export interface RecordablePlayingSource
  extends PresenceSource<PlayingPresenceCard> {
  record: (
    input: PlayedInput,
    context: PresenceContext
  ) => Promise<PlayingPresenceCard>;
}

export interface BuildingFallback {
  description?: string;
  href?: string;
  label?: string;
  metadata?: JsonRecord;
  repo?: string;
  source?: string;
  title: string;
  updatedAt?: Date | string;
}

export interface PlayingFallback {
  device?: string;
  href?: string;
  label?: string;
  metadata?: JsonRecord;
  platform?: string;
  source?: string;
  title: string;
  updatedAt?: Date | string;
}

export interface ListeningFallback {
  album?: string;
  artist?: string;
  href?: string;
  image?: string;
  isNowPlaying?: boolean;
  label?: string;
  metadata?: JsonRecord;
  source?: string;
  title: string;
  updatedAt?: Date | string;
}

export interface PresenceFallbacks {
  building?: BuildingFallback;
  listening?: ListeningFallback;
  playing?: PlayingFallback;
}

export interface PresenceSources {
  building?: false | null | PresenceSource;
  listening?: false | null | PresenceSource;
  playing?: false | null | PresenceSource;
}

export interface PresenceStore {
  delete: (key: string) => Promise<void>;
  get: <TValue>(key: string) => Promise<TValue | null>;
  set: <TValue>(
    key: string,
    value: TValue,
    options?: { ttlSeconds?: number }
  ) => Promise<void>;
}

export interface PresenceCacheOptions {
  key?: string;
  /** Base key for per-kind last-good entries. Each stored key appends the kind. */
  lastGoodKey?: string;
  store?: PresenceStore;
  /**
   * Expiry for the snapshot cache. A positive value is forwarded to the
   * configured store; zero disables snapshot persistence. Must be a finite,
   * non-negative number. Defaults to 60.
   */
  ttlSeconds?: number;
  /**
   * Optional expiry applied independently to each last-good card. Omit it to
   * retain recovery data indefinitely; zero clears and disables last-good
   * persistence. Must be a finite, non-negative number.
   */
  lastGoodTtlSeconds?: number;
}

export interface PresenceConfig {
  cache?: false | PresenceCacheOptions;
  fallbacks?: PresenceFallbacks;
  fetch?: FetchLike;
  logger?: PresenceLogger;
  sources?: PresenceSources;
}

export interface GetPresenceSnapshotOptions {
  bypassCache?: boolean;
  now?: Date;
}

export interface PresenceClient {
  getSnapshot: (options?: GetPresenceSnapshotOptions) => Promise<PresenceSnapshot>;
  /** Always available on definePresence clients. Older custom clients may omit it. */
  recordListening?: (
    input: ListeningInput,
    options?: { now?: Date }
  ) => Promise<ListeningPresenceCard>;
  recordPlayed: (input: PlayedInput, options?: { now?: Date }) => Promise<PlayingPresenceCard>;
}
