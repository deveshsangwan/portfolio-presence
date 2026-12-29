import { PresenceError } from "../core/errors";
import type {
  FetchLike,
  ListeningPresenceCard,
  PresenceSource
} from "../core/types";
import { dateToIso, isHttpUrl, isRecord, withoutUndefined } from "../core/utils";

export interface LastFmSourceOptions {
  apiBaseUrl?: string;
  apiKey: string;
  blockedArtists?: string[];
  blockedTracks?: string[];
  fetch?: FetchLike;
  recentLabel?: string;
  sourceName?: string;
  username: string;
  nowPlayingLabel?: string;
}

export function lastFmSource(
  options: LastFmSourceOptions
): PresenceSource<ListeningPresenceCard> {
  return {
    kind: "listening",
    source: options.sourceName ?? "lastfm",

    allowsCachedCard(card) {
      return card.kind === "listening" && isAllowedTrack(card.title, card.artist, options);
    },

    async getCard(context) {
      const fetchImpl = options.fetch ?? context.fetch;
      const response = await fetchImpl(createLastFmUrl(options));

      if (!response.ok) {
        throw new PresenceError(`Last.fm API returned ${response.status}.`, {
          code: "lastfm_request_failed",
          status: response.status
        });
      }

      const payload: unknown = await response.json();

      for (const track of readTracks(payload)) {
        if (!isRecord(track) || typeof track.name !== "string" || !track.name.trim()) {
          continue;
        }

        const artist = readText(track.artist);

        if ((track.artist !== undefined && !artist) || !isAllowedTrack(track.name, artist, options)) {
          continue;
        }

        const isNowPlaying = isRecord(track["@attr"]) && track["@attr"].nowplaying === "true";
        const updatedAt = isNowPlaying
          ? context.now.toISOString()
          : dateFromUnixSeconds(track.date);

        return withoutUndefined({
          album: readText(track.album),
          artist,
          href: typeof track.url === "string" && isHttpUrl(track.url) ? track.url : undefined,
          image: selectLargestImage(track.image),
          isNowPlaying,
          kind: "listening" as const,
          label: isNowPlaying
            ? options.nowPlayingLabel ?? "Listening to"
            : options.recentLabel ?? "Listened to",
          source: options.sourceName ?? "lastfm",
          title: track.name,
          updatedAt
        });
      }

      return null;
    }
  };
}

function createLastFmUrl(options: LastFmSourceOptions) {
  const url = new URL(options.apiBaseUrl ?? "https://ws.audioscrobbler.com/2.0/");
  url.searchParams.set("method", "user.getrecenttracks");
  url.searchParams.set("user", options.username);
  url.searchParams.set("api_key", options.apiKey);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "5");
  return url;
}

function readTracks(payload: unknown): unknown[] {
  if (isRecord(payload) && payload.error) {
    const message = typeof payload.message === "string" ? payload.message : "Last.fm API returned an error.";

    throw new PresenceError(message, { code: "lastfm_api_error", status: 502 });
  }

  if (!isRecord(payload) || !isRecord(payload.recenttracks)) {
    throw new PresenceError("Last.fm API returned an invalid response.", {
      code: "lastfm_invalid_response",
      status: 502
    });
  }

  const track = payload.recenttracks.track;
  return Array.isArray(track) ? track : [track];
}

function readText(value: unknown) {
  if (!isRecord(value) || typeof value["#text"] !== "string") {
    return undefined;
  }

  return value["#text"] || undefined;
}

function dateFromUnixSeconds(date: unknown) {
  if (!isRecord(date) || typeof date.uts !== "string" || !date.uts.trim()) {
    return undefined;
  }

  return dateToIso(new Date(Number(date.uts) * 1000));
}

function isAllowedTrack(title: string, artist: string | undefined, options: LastFmSourceOptions) {
  const artistName = artist?.toLowerCase();
  const name = title.toLowerCase();
  const blockedArtists = new Set(options.blockedArtists?.map((value) => value.toLowerCase()));
  const blockedTracks = new Set(options.blockedTracks?.map((value) => value.toLowerCase()));

  if (artistName && blockedArtists.has(artistName)) {
    return false;
  }

  if (name && blockedTracks.has(name)) {
    return false;
  }

  return true;
}

function selectLargestImage(images: unknown) {
  if (!Array.isArray(images)) {
    return undefined;
  }

  return images.map(readText).reverse().find(isHttpUrl);
}
