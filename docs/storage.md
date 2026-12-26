# Storage

`memoryStore()` is included for local development and simple demos.

It is not production-safe for serverless deployments because data can disappear
on cold starts. Use persistent storage for game and listening events and for
last-good snapshot recovery.

The store contract is intentionally small:

```ts
interface PresenceStore {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T, options?: { ttlSeconds?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}
```

Good production options include Redis, Upstash, Vercel KV, Postgres, or any
storage you already run for your portfolio.

## TTL behavior

The package owns the cache policy and passes it to `PresenceStore.set`:

- `cache.ttlSeconds` expires the regular snapshot cache. The default is 60 seconds.
- `cache.lastGoodTtlSeconds` optionally expires last-good recovery data. Omit it
  to keep recovery data indefinitely.
- `playedEventSource({ ttlSeconds })` optionally expires the last recorded game.
- `listeningEventSource({ ttlSeconds })` optionally expires the last recorded song.
- A TTL of `0` means the corresponding key is not retained.
- A zero snapshot TTL bypasses an existing snapshot and removes it on refresh.
- TTLs must be finite, non-negative numbers. The snapshot expiry must fit in a
  JavaScript Date.

The store adapter owns the backend-specific operation. For example, a Redis
adapter should translate a positive `ttlSeconds` into its client's expiry option
(such as `EX`) and should write without an expiry when the option is omitted.
Only fresh source cards update last-good recovery data. A refresh without a
fresh card leaves recovery data and its expiry unchanged. Each kind uses a
derived key in the form `<lastGoodKey>:<kind>`, so one kind cannot renew or
overwrite another kind's recovery entry. A zero last-good TTL clears the
derived keys and the legacy aggregate key.

Legacy aggregate recovery entries remain readable without being rewritten or
moved. Their original store expiry stays in effect, and current per-kind entries
take precedence. Only newly fresh source cards write per-kind recovery entries.

The snapshot also contains an application-level `expiresAt` value, which prevents
stale reads from stores that cannot enforce physical TTLs.

## Recording and shared keys

Clients reading and recording the same events must share a store, snapshot key
and recovery base. Reserve `<snapshotKey>:revision:playing` and
`<snapshotKey>:revision:listening` for the library. Keep event keys separate.
Each recording replaces one persistent revision marker and invalidates the
snapshot. A refresh already in progress can finish with its original data, but
a later read ignores that snapshot if the revision has changed.

After an event is recorded, its recovery key includes the revision after the
kind. A new recording retires that kind's previous recovery entry. Other kinds
keep their own expiry. Stores must provide read-after-write consistency.
When changing accounts, providers or visibility settings, rotate both cache
keys together or clear the old namespace, including any separate CDN cache.
