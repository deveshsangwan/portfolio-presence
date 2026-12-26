import {
  definePresence,
  listeningEventSource,
  memoryStore,
  playedEventSource,
  wakatimeSource,
  type PresenceStore
} from "portfolio-presence";

// Next can load separate copies of this module for each route. This demo
// shares one store per process. Use persistent storage across instances.
declare global {
  var portfolioPresenceStore: PresenceStore | undefined;
}

const store = globalThis.portfolioPresenceStore ??= memoryStore();
const wakatimeApiKey = process.env.WAKATIME_API_KEY;

export const presence = definePresence({
  cache: {
    store,
    ttlSeconds: 60
  },
  fallbacks: {
    building: {
      href: "https://github.com/deveshsangwan/portfolio-presence",
      title: "portfolio-presence"
    },
    playing: {
      platform: "ios",
      title: "MCOC"
    }
  },
  sources: {
    building: wakatimeApiKey
      ? wakatimeSource({
          apiKey: wakatimeApiKey,
          projects: [
            {
              href: "https://github.com/deveshsangwan/portfolio-presence",
              name: "portfolio-presence"
            }
          ]
        })
      : false,
    listening: listeningEventSource({ store, sourceName: "apple-music" }),
    playing: playedEventSource({ store })
  }
});
