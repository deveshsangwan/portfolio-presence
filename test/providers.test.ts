import { describe, expect, it, vi } from "vitest";
import { definePresence, githubSource, lastFmSource, memoryStore, wakatimeSource } from "../src";

const context = { fetch, now: new Date("2026-06-13T12:30:00Z") };

describe("GitHub repository visibility", () => {
  it("publishes only configured details for a private repo", async () => {
    const building = githubSource({
      allowPrivate: true,
      username: "owner",
      repos: [{ name: "private-work", label: "Public project", href: "https://example.test/" }],
      fetch: async () => Response.json({
        private: true,
        name: "private-work",
        full_name: "owner/private-work",
        html_url: "https://github.com/owner/private-work",
        description: "Confidential client"
      })
    });

    const snapshot = await definePresence({ sources: { building } }).getSnapshot();

    expect(snapshot.cards).toEqual([{
      href: "https://example.test/",
      kind: "building",
      label: "Building",
      source: "github",
      stale: false,
      title: "Public project"
    }]);
    expect(JSON.stringify(snapshot)).not.toMatch(/private-work|Confidential client/);
  });

  it.each([true, false])("caches a safe GitHub card or manual fallback (available %s)", async (available) => {
    const fetch = vi.fn(async () => Response.json(
      available ? [{ private: false, name: "app", description: "Public" }] : []
    ));
    const presence = definePresence({
      sources: { building: githubSource({ username: "owner", mode: "public", fetch }) },
      fallbacks: { building: { title: "Manual", description: "Public" } }
    });

    const first = await presence.getSnapshot();
    expect(first.cards[0]?.title).toBe(available ? "App" : "Manual");
    expect(await presence.getSnapshot()).toEqual(first);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("filters partial and conflicting public identities before selecting a card", async () => {
    const building = githubSource({
      mode: "public",
      username: "owner",
      excludeRepos: ["OWNER/hidden", "short"],
      fetch: async () => Response.json([
        { private: false, name: "Hidden" },
        { private: false, name: "hidden", owner: { login: "Owner" } },
        { private: false, full_name: "owner/Short" },
        { private: false, full_name: "owner/visible", name: "hidden" },
        { private: false, name: "foreign", owner: { login: "another" } },
        { private: false, full_name: "owner/allowed" }
      ])
    });

    await expect(building.getCard(context)).resolves.toMatchObject({
      repo: "owner/allowed",
      title: "Allowed"
    });
  });

  it("rechecks owner-qualified exclusions on cached cards and recovery", async () => {
    const store = memoryStore();
    const client = (excludeRepos: string[]) => definePresence({
      cache: { store },
      sources: {
        building: githubSource({
          mode: "public",
          username: "owner",
          excludeRepos,
          fetch: async () => excludeRepos.length
            ? new Response(null, { status: 503 })
            : Response.json([{ private: false, name: "Hidden" }])
        })
      }
    });

    expect((await client([]).getSnapshot()).cards[0]?.title).toBe("Hidden");
    expect((await client(["OWNER/hidden"]).getSnapshot()).cards).toEqual([]);
  });

  it.each([
    { private: false, title: "Renamed", repo: "team/old" },
    { private: true, title: "Private project", repo: undefined }
  ])("reuses a renamed repo across clients and outages (private $private)", async (scenario) => {
    const store = memoryStore();
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({
        name: "renamed",
        full_name: "team/renamed",
        private: scenario.private
      }))
      .mockResolvedValue(new Response(null, { status: 503 }));
    const client = () => definePresence({
      cache: { store },
      sources: {
        building: githubSource({
          username: "owner",
          allowPrivate: true,
          repos: [{ owner: "team", name: "old", href: "javascript:void(0)" }],
          fetch
        })
      }
    });

    const first = await client().getSnapshot();
    const card = first.cards[0];

    expect(card?.title).toBe(scenario.title);
    expect(card).not.toHaveProperty("href");
    expect(card?.kind === "building" && card.repo).toBe(scenario.repo);
    expect(await client().getSnapshot()).toEqual(first);
    expect(fetch).toHaveBeenCalledOnce();

    const recovered = await client().getSnapshot({ bypassCache: true });

    expect(recovered.cards).toEqual([{ ...card, stale: true }]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("accepts undefined misses from JavaScript stores for event revisions", async () => {
    const store = memoryStore();
    const get = store.get;
    vi.spyOn(store, "get").mockImplementation(async (key) => (await get(key)) ?? undefined);
    const building = githubSource({
      username: "owner",
      mode: "public",
      fetch: async () => Response.json([{ private: false, name: "app" }])
    });
    const client = definePresence({ cache: { store }, sources: { building } });

    const first = await client.getSnapshot();

    expect(first.cards[0]?.title).toBe("App");
    expect(await client.getSnapshot({ now: new Date(Date.now() + 1000) })).toEqual(first);
  });

  it("drops a cached private alias when private repositories are disabled", async () => {
    const store = memoryStore();
    const client = (allowPrivate: boolean) => definePresence({
      cache: { store },
      sources: {
        building: githubSource({
          username: "owner",
          allowPrivate,
          repos: [{ name: "hidden", label: "Alias" }],
          fetch: async () => Response.json({ private: true })
        })
      }
    });

    expect((await client(true).getSnapshot()).cards[0]?.title).toBe("Alias");
    expect((await client(false).getSnapshot()).cards).toEqual([]);
  });

  it("rejects old private descriptions from both cache layers during an outage", async () => {
    const store = memoryStore();
    const legacy = definePresence({
      cache: { store },
      sources: {
        building: {
          kind: "building",
          source: "github",
          async getCard() {
            return {
              kind: "building",
              source: "github",
              title: "Public project",
              label: "Building",
              description: "Confidential client"
            };
          }
        }
      }
    });
    await legacy.getSnapshot();

    const building = githubSource({
      username: "owner",
      allowPrivate: true,
      repos: ["private-work"],
      fetch: async () => new Response(null, { status: 503 })
    });
    const presence = definePresence({ cache: { store }, sources: { building } });

    await expect(presence.getSnapshot()).resolves.toMatchObject({
      cards: [],
      sources: { building: { status: "error" } }
    });
  });

  it.each(["", "/repo", "owner/", "owner/ /", "owner/  ", "owner/repo/extra"])(
    "rejects malformed shorthand %j during configuration",
    (repo) => {
      expect(() => githubSource({ username: "owner", repos: [repo] })).toThrowError(
        expect.objectContaining({ code: "invalid_github_repo", status: 400 })
      );
    }
  );

  it("keeps the owner in a valid two-part shorthand", async () => {
    const building = githubSource({
      username: "owner",
      repos: ["another/project"],
      fetch: async (url) => {
        expect(String(url)).toBe("https://api.github.com/repos/another/project");

        return Response.json({ private: false, name: "project" });
      }
    });

    await expect(building.getCard(context)).resolves.toMatchObject({ title: "Project" });
  });

  it("skips malformed rows without treating unknown visibility as public", async () => {
    const building = githubSource({
      mode: "public",
      username: "owner",
      fetch: async () => Response.json([
        { name: "unknown" },
        { name: "bad", private: false, description: { raw: true } },
        { name: "visible", private: false, description: "Public" }
      ])
    });

    await expect(building.getCard(context)).resolves.toMatchObject({
      title: "Visible",
      description: "Public"
    });
  });

  it("reports an unusable allowlisted response as a provider failure", async () => {
    const building = githubSource({
      username: "owner",
      repos: ["project"],
      fetch: async () => Response.json({ private: false, description: { raw: true } })
    });

    await expect(building.getCard(context)).rejects.toMatchObject({
      code: "github_invalid_response",
      status: 502
    });
  });
});

describe("Last.fm responses", () => {
  it("finds the next usable track after malformed or blocked rows", async () => {
    const listening = lastFmSource({
      username: "listener",
      apiKey: "secret",
      blockedArtists: ["Blocked"],
      fetch: async () => Response.json({
        recenttracks: {
          track: [
            {},
            { name: "Malformed", artist: { "#text": {} } },
            { name: "Hidden", artist: { "#text": "blocked" } },
            { name: "Song", album: { "#text": "Record" } }
          ]
        }
      })
    });

    await expect(listening.getCard(context)).resolves.toMatchObject({
      album: "Record",
      title: "Song"
    });
  });

  it("keeps malformed optional metadata out of a single-track response", async () => {
    const listening = lastFmSource({
      username: "listener",
      apiKey: "secret",
      fetch: async () => Response.json({
        recenttracks: {
          track: {
            name: "Song",
            album: { "#text": { raw: true } },
            url: ["https://example.test/"],
            image: [null, { "#text": ["https://example.test/"] }],
            date: { uts: "1e100" }
          }
        }
      })
    });

    await expect(listening.getCard(context)).resolves.toEqual({
      kind: "listening",
      label: "Listened to",
      source: "lastfm",
      title: "Song",
      isNowPlaying: false
    });
  });
});

it.each(["?", "#", "?#"])("appends the WakaTime endpoint after an empty %s", async (suffix) => {
  const building = wakatimeSource({
    apiBaseUrl: `https://example.test/api/v1/${suffix}`,
    apiKey: "secret",
    projects: ["example"],
    fetch: async (input) => {
      expect(new URL(String(input)).pathname).toBe("/api/v1/users/current/projects");

      return Response.json({ data: [] });
    }
  });

  await expect(building.getCard(context)).resolves.toBeNull();
});
