import { PresenceError } from "../core/errors";
import { setStoreValue } from "../core/store";
import type {
  ListeningPresenceCard,
  PresenceStore,
  RecordableListeningSource
} from "../core/types";
import { cleanString, parseTimestamp, withoutUndefined } from "../core/utils";

export interface ListeningEventSourceOptions {
  key?: string;
  label?: string;
  sourceName?: string;
  store: PresenceStore;
  /** Omit to retain the last track indefinitely. Zero disables persistence. */
  ttlSeconds?: number;
}

export function listeningEventSource(
  options: ListeningEventSourceOptions
): RecordableListeningSource {
  const key = options.key ?? "portfolio-presence:listening:last";
  const source = options.sourceName ?? "shortcut";

  return {
    kind: "listening",
    source,

    async getCard() {
      return options.store.get<ListeningPresenceCard>(key);
    },

    async record(input, context) {
      const title = cleanString(input.title, 120);
      const artist = cleanString(input.artist, 120);

      if (!title || !artist) {
        throw new PresenceError("Track title and artist are required.", {
          code: "listening_track_required",
          status: 400
        });
      }

      const card = withoutUndefined({
        album: cleanString(input.album, 120),
        artist,
        isNowPlaying: false,
        kind: "listening" as const,
        label: options.label ?? "Listened to",
        source,
        title,
        updatedAt: parseTimestamp(input.occurredAt, context.now).toISOString()
      });

      await setStoreValue(options.store, key, card, options.ttlSeconds);

      return card;
    }
  };
}
