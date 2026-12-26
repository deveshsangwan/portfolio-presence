// @vitest-environment jsdom

import { act, createElement, StrictMode, useLayoutEffect } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PresenceSnapshot } from "../src";
import {
  usePresence,
  type UsePresenceOptions,
  type UsePresenceResult
} from "../src/react";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const initialSnapshot: PresenceSnapshot = {
  cards: [
    {
      kind: "building",
      label: "Building",
      source: "github",
      title: "portfolio-presence"
    }
  ],
  generatedAt: "2026-08-31T10:00:00.000Z",
  sources: {
    building: { source: "github", status: "fresh" },
    listening: { status: "disabled" },
    playing: { status: "disabled" }
  }
};

const refreshedSnapshot: PresenceSnapshot = {
  ...initialSnapshot,
  generatedAt: "2026-08-31T10:05:00.000Z"
};

const postVisibleSnapshot: PresenceSnapshot = {
  ...initialSnapshot,
  generatedAt: "2026-08-31T10:10:00.000Z"
};

const completeSnapshot: PresenceSnapshot = {
  cards: [
    {
      description: "",
      href: "/projects/portfolio-presence",
      kind: "building",
      label: "Building",
      metadata: {
        progress: 0,
        public: true,
        details: { tags: ["typescript", null, false, { count: 2 }] }
      },
      repo: "deveshsangwan/portfolio-presence",
      source: "custom-building",
      stale: false,
      title: "portfolio-presence",
      updatedAt: "2026-08-31T10:00:00.000Z"
    },
    {
      device: "Phone",
      href: "app://games/example",
      kind: "playing",
      label: "Playing",
      metadata: {},
      platform: "ios",
      source: "played",
      stale: true,
      title: "Example Game",
      updatedAt: "2026-08-31T09:00:00.000Z"
    },
    {
      album: "An Album",
      artist: "An Artist",
      href: "https://example.test/track",
      image: "/album.jpg",
      isNowPlaying: false,
      kind: "listening",
      label: "Listening to",
      source: "lastfm",
      title: "A Track"
    }
  ],
  generatedAt: "2026-08-31T10:05:00.000Z",
  sources: {
    building: {
      source: "custom-building",
      status: "fallback",
      updatedAt: "2026-08-31T10:00:00.000Z"
    },
    listening: { source: "lastfm", status: "fresh" },
    playing: {
      source: "played",
      status: "stale",
      updatedAt: "2026-08-31T09:00:00.000Z"
    }
  }
};

const presenceKinds = ["building", "playing", "listening"] as const;

interface HookProbeProps {
  endpoint?: string;
  onRender?: (result: UsePresenceResult) => void;
  options?: UsePresenceOptions;
  refreshOnLayout?: boolean;
}

interface HookRender {
  container: HTMLDivElement;
  rerender: (props: HookProbeProps) => Promise<void>;
  unmount: () => Promise<void>;
}

interface HookRenderOptions {
  strictMode?: boolean;
}

interface Deferred<TValue> {
  promise: Promise<TValue>;
  resolve: (value: TValue) => void;
}

const mountedRoots = new Set<Root>();

function HookProbe({
  endpoint = "/api/presence",
  onRender,
  options,
  refreshOnLayout
}: HookProbeProps) {
  const result = usePresence(endpoint, options);

  useLayoutEffect(() => {
    onRender?.(result);
  }, [onRender, result]);

  useLayoutEffect(() => {
    if (refreshOnLayout) {
      void result.refresh();
    }
  }, [endpoint, refreshOnLayout, result.refresh]);

  return createElement(
    "output",
    { "data-testid": "presence" },
    JSON.stringify({
      generatedAt: result.snapshot?.generatedAt ?? null,
      status: result.status
    })
  );
}

async function renderHook(
  props: HookProbeProps,
  renderOptions: HookRenderOptions = {}
): Promise<HookRender> {
  const container = document.createElement("div");
  const root = createRoot(container);
  document.body.append(container);
  mountedRoots.add(root);

  const rerender = async (nextProps: HookProbeProps) => {
    await act(async () => {
      const probe = createElement(HookProbe, nextProps);
      root.render(
        renderOptions.strictMode
          ? createElement(StrictMode, null, probe)
          : probe
      );
    });
  };

  await rerender(props);

  return {
    container,
    rerender,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      mountedRoots.delete(root);
      container.remove();
    }
  };
}

function readHookState(container: HTMLElement) {
  const output = container.querySelector('[data-testid="presence"]');

  if (!output?.textContent) {
    throw new Error("The hook probe did not render its state.");
  }

  return JSON.parse(output.textContent) as {
    generatedAt: string | null;
    status: string;
  };
}

function createSnapshotResponse(snapshot: unknown) {
  return new Response(JSON.stringify(snapshot), {
    headers: { "content-type": "application/json" },
    status: 200
  });
}

function createDeferred<TValue>(): Deferred<TValue> {
  let resolve: (value: TValue) => void = (_value) => {
    throw new Error("The deferred promise is not ready.");
  };
  const promise = new Promise<TValue>((promiseResolve) => {
    resolve = promiseResolve;
  });

  return { promise, resolve };
}

function requireHookResult(
  result: UsePresenceResult | undefined
): UsePresenceResult {
  if (!result) {
    throw new Error("The hook probe has not rendered.");
  }

  return result;
}

afterEach(async () => {
  for (const root of mountedRoots) {
    await act(async () => {
      root.unmount();
    });
  }

  mountedRoots.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("usePresence", () => {
  it("starts with a server snapshot without requesting it again", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const rendered = await renderHook({
      options: { fetcher, initialSnapshot }
    });

    expect(readHookState(rendered.container)).toEqual({
      generatedAt: initialSnapshot.generatedAt,
      status: "success"
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("revalidates a server snapshot on mount when requested", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      createSnapshotResponse(refreshedSnapshot)
    );
    const rendered = await renderHook({
      options: {
        fetcher,
        initialSnapshot,
        revalidateOnMount: true
      }
    });

    expect(fetcher).toHaveBeenCalledOnce();
    expect(readHookState(rendered.container)).toEqual({
      generatedAt: refreshedSnapshot.generatedAt,
      status: "success"
    });
  });

  it.each([
    {
      name: "an error payload",
      body: { error: "temporarily unavailable" }
    },
    {
      name: "an unknown card kind",
      body: {
        ...refreshedSnapshot,
        cards: [
          {
            kind: "working",
            label: "Working",
            source: "custom",
            title: "portfolio-presence"
          }
        ]
      }
    },
    ...[null, false, 42, "unavailable", [], {}].map((body) => ({
      name: `an invalid top level ${JSON.stringify(body)}`,
      body
    })),
    ...[undefined, null, {}, "cards"].map((cards) => ({
      name: `invalid cards ${JSON.stringify(cards)}`,
      body: { ...refreshedSnapshot, cards }
    })),
    ...[undefined, null, 42].map((generatedAt) => ({
      name: `an invalid generatedAt ${JSON.stringify(generatedAt)}`,
      body: { ...refreshedSnapshot, generatedAt }
    })),
    ...[undefined, null, []].map((sources) => ({
      name: `invalid sources ${JSON.stringify(sources)}`,
      body: { ...refreshedSnapshot, sources }
    })),
    ...[null, false, 42, "card", []].map((card) => ({
      name: `an invalid card ${JSON.stringify(card)}`,
      body: { ...refreshedSnapshot, cards: [card] }
    })),
    ...presenceKinds.flatMap((kind) =>
      ["kind", "label", "title", "source"].flatMap((field) =>
        [undefined, null, 42].map((value) => ({
          name: `a ${kind} card with ${field} ${JSON.stringify(value)}`,
          body: {
            ...refreshedSnapshot,
            cards: [
              ...refreshedSnapshot.cards,
              { kind, label: "Activity", source: "custom", title: "Example", [field]: value }
            ]
          }
        }))
      )
    ),
    ...presenceKinds.flatMap((kind) =>
      ["href", "updatedAt", "stale"].flatMap((field) =>
        [null, 42].map((value) => ({
          name: `a ${kind} card with ${field} ${JSON.stringify(value)}`,
          body: {
            ...refreshedSnapshot,
            cards: [{ kind, label: "Activity", source: "custom", title: "Example", [field]: value }]
          }
        }))
      )
    ),
    ...[
      { kind: "building", field: "description" },
      { kind: "building", field: "repo" },
      { kind: "playing", field: "device" },
      { kind: "playing", field: "platform" },
      { kind: "listening", field: "album" },
      { kind: "listening", field: "artist" },
      { kind: "listening", field: "image" },
      { kind: "listening", field: "isNowPlaying" }
    ].flatMap(({ kind, field }) =>
      [null, 42].map((value) => ({
        name: `a ${kind} card with ${field} ${JSON.stringify(value)}`,
        body: {
          ...refreshedSnapshot,
          cards: [{ kind, label: "Activity", source: "custom", title: "Example", [field]: value }]
        }
      }))
    ),
    ...[null, [], "metadata", 42].map((metadata) => ({
      name: `invalid metadata ${JSON.stringify(metadata)}`,
      body: {
        ...refreshedSnapshot,
        cards: [{ kind: "building", label: "Building", source: "custom", title: "Example", metadata }]
      }
    })),
    ...presenceKinds.flatMap((kind) =>
      [undefined, null, [], {}, { status: "unknown" }, { status: 42 }].map((state) => ({
        name: `an invalid ${kind} source state ${JSON.stringify(state)}`,
        body: {
          ...refreshedSnapshot,
          sources: { ...refreshedSnapshot.sources, [kind]: state }
        }
      }))
    ),
    ...presenceKinds.flatMap((kind) =>
      ["source", "updatedAt"].flatMap((field) =>
        [null, 42].map((value) => ({
          name: `a ${kind} source with ${field} ${JSON.stringify(value)}`,
          body: {
            ...refreshedSnapshot,
            sources: {
              ...refreshedSnapshot.sources,
              [kind]: { status: "fresh", [field]: value }
            }
          }
        }))
      )
    )
  ])("rejects a malformed successful response containing $name", async ({ body }) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createSnapshotResponse(body))
      .mockResolvedValueOnce(createSnapshotResponse(postVisibleSnapshot));
    let hookResult: UsePresenceResult | undefined;
    await renderHook({
      onRender: (result) => {
        hookResult = result;
      },
      options: { fetcher, initialSnapshot, revalidateOnMount: true }
    });

    const result = requireHookResult(hookResult);

    expect(result.snapshot).toBe(initialSnapshot);
    expect(result.status).toBe("error");
    expect(result.error).toBeInstanceOf(Error);

    await act(async () => {
      await result.refresh();
    });

    expect(requireHookResult(hookResult)).toMatchObject({
      error: null,
      snapshot: postVisibleSnapshot,
      status: "success"
    });
  });

  it.each([
    { name: "minimal cards", body: initialSnapshot },
    { name: "all card variants and optional data", body: completeSnapshot },
    {
      name: "a currently playing track",
      body: {
        ...completeSnapshot,
        cards: completeSnapshot.cards.map((card) =>
          card.kind === "listening" ? { ...card, isNowPlaying: true } : card
        )
      }
    },
    {
      name: "additional fields",
      body: {
        ...initialSnapshot,
        version: "custom",
        cards: initialSnapshot.cards.map((card) => ({ ...card, custom: [1, 2] })),
        sources: {
          ...initialSnapshot.sources,
          building: { status: "fresh", custom: true }
        }
      }
    },
    ...["fresh", "fallback", "stale", "empty", "disabled", "error"].map((status) => ({
      name: `an empty snapshot with ${status} sources`,
      body: {
        cards: [],
        generatedAt: initialSnapshot.generatedAt,
        sources: {
          building: { status },
          listening: { status },
          playing: { status }
        }
      }
    }))
  ])("accepts a successful response containing $name", async ({ body }) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(createSnapshotResponse(body));
    let hookResult: UsePresenceResult | undefined;
    await renderHook({
      onRender: (result) => {
        hookResult = result;
      },
      options: { fetcher }
    });

    expect(requireHookResult(hookResult)).toMatchObject({
      error: null,
      snapshot: body,
      status: "success"
    });
  });

  it("reports a malformed initial response without creating a snapshot and can retry", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createSnapshotResponse({ error: "unavailable" }))
      .mockResolvedValueOnce(createSnapshotResponse(completeSnapshot));
    let hookResult: UsePresenceResult | undefined;
    await renderHook({
      onRender: (result) => {
        hookResult = result;
      },
      options: { fetcher }
    });

    expect(requireHookResult(hookResult)).toMatchObject({
      error: expect.any(Error),
      snapshot: null,
      status: "error"
    });

    await act(async () => {
      await requireHookResult(hookResult).refresh();
    });

    expect(requireHookResult(hookResult)).toMatchObject({
      error: null,
      snapshot: completeSnapshot,
      status: "success"
    });
  });

  it.each([
    {
      name: "a malformed snapshot",
      createResponse: () => createSnapshotResponse({ error: "unavailable" })
    },
    {
      name: "an HTTP failure",
      createResponse: () => new Response("unavailable", { status: 503 })
    },
    {
      name: "invalid JSON",
      createResponse: () => new Response("{", { status: 200 })
    },
    {
      name: "non-finite nested metadata",
      createResponse: () => new Response(
        JSON.stringify(completeSnapshot).replace('"progress":0', '"progress":1e400'),
        { status: 200 }
      )
    }
  ])("retains the latest fetched snapshot after $name and recovers", async ({ createResponse }) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createSnapshotResponse(completeSnapshot))
      .mockResolvedValueOnce(createResponse())
      .mockResolvedValueOnce(createSnapshotResponse(postVisibleSnapshot));
    let hookResult: UsePresenceResult | undefined;
    await renderHook({
      onRender: (result) => {
        hookResult = result;
      },
      options: { fetcher, initialSnapshot, revalidateOnMount: true }
    });
    const fetchedSnapshot = requireHookResult(hookResult).snapshot;

    expect(fetchedSnapshot).toEqual(completeSnapshot);

    await act(async () => {
      await requireHookResult(hookResult).refresh();
    });

    const failedResult = requireHookResult(hookResult);

    expect(failedResult.snapshot).toBe(fetchedSnapshot);
    expect(failedResult.status).toBe("error");
    expect(failedResult.error).toBeInstanceOf(Error);

    await act(async () => {
      await failedResult.refresh();
    });

    expect(requireHookResult(hookResult)).toMatchObject({
      error: null,
      snapshot: postVisibleSnapshot,
      status: "success"
    });
  });

  it("hydrates a server snapshot without changing the first client render", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const renderStates: UsePresenceResult["status"][] = [];
    const probe = createElement(HookProbe, {
      onRender: (result) => {
        renderStates.push(result.status);
      },
      options: { fetcher, initialSnapshot }
    });
    const container = document.createElement("div");
    container.innerHTML = renderToString(probe);
    document.body.append(container);
    const hydrationErrors = vi.spyOn(console, "error");

    await act(async () => {
      mountedRoots.add(hydrateRoot(container, probe));
    });

    expect(renderStates).toEqual(["success"]);
    expect(readHookState(container)).toEqual({
      generatedAt: initialSnapshot.generatedAt,
      status: "success"
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(hydrationErrors).not.toHaveBeenCalled();
  });

  it("lets consumers refresh during their layout effect", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      createSnapshotResponse(refreshedSnapshot)
    );
    const rendered = await renderHook({
      options: { fetcher, initialSnapshot },
      refreshOnLayout: true
    });

    expect(fetcher).toHaveBeenCalledOnce();
    expect(readHookState(rendered.container).generatedAt).toBe(
      refreshedSnapshot.generatedAt
    );
  });

  it("keeps layout refresh ready during Strict Mode effect replay", async () => {
    const firstResponse = createDeferred<Response>();
    const replayResponse = createDeferred<Response>();
    const requestSignals: Array<AbortSignal | null | undefined> = [];
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
      requestSignals.push(init?.signal);
      return requestSignals.length === 1
        ? firstResponse.promise
        : replayResponse.promise;
    });
    let hookResult: UsePresenceResult | undefined;
    const rendered = await renderHook(
      {
        onRender: (result) => {
          hookResult = result;
        },
        options: { fetcher, initialSnapshot },
        refreshOnLayout: true
      },
      { strictMode: true }
    );

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(requestSignals[0]?.aborted).toBe(true);
    expect(requestSignals[1]?.aborted).toBe(false);

    const replayRequest = requireHookResult(hookResult).refresh();
    await act(async () => {
      replayResponse.resolve(createSnapshotResponse(refreshedSnapshot));
      await replayRequest;
      firstResponse.resolve(createSnapshotResponse(initialSnapshot));
      await Promise.resolve();
    });
    expect(readHookState(rendered.container).generatedAt).toBe(
      refreshedSnapshot.generatedAt
    );
  });

  it("fetches on mount when no server snapshot is available", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      createSnapshotResponse(initialSnapshot)
    );
    const rendered = await renderHook({
      options: { fetcher, revalidateOnMount: false }
    });

    expect(fetcher).toHaveBeenCalledOnce();
    expect(readHookState(rendered.container)).toEqual({
      generatedAt: initialSnapshot.generatedAt,
      status: "success"
    });
  });

  it("does not refetch on each render with an inline fetcher", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createSnapshotResponse(initialSnapshot))
      .mockReturnValue(createDeferred<Response>().promise);

    function InlineFetcherProbe() {
      const { status } = usePresence("/api/presence", {
        fetcher: (input, init) => fetcher(input, init)
      });

      return status;
    }

    const container = document.createElement("div");
    const root = createRoot(container);
    mountedRoots.add(root);

    await act(async () => {
      root.render(createElement(InlineFetcherProbe));
    });

    expect(fetcher).toHaveBeenCalledOnce();
    expect(container.textContent).toBe("success");
  });

  it("finishes active work and uses the replacement fetcher on the next refresh", async () => {
    const response = createDeferred<Response>();
    const first = vi.fn<typeof fetch>().mockReturnValue(response.promise);
    const second = vi.fn<typeof fetch>().mockResolvedValue(
      createSnapshotResponse(refreshedSnapshot)
    );
    let hookResult: UsePresenceResult | undefined;
    const rendered = await renderHook({
      options: { fetcher: first },
      onRender: (result) => {
        hookResult = result;
      }
    });
    const { refresh } = requireHookResult(hookResult);

    await rendered.rerender({ options: { fetcher: second } });

    await act(async () => {
      response.resolve(createSnapshotResponse(initialSnapshot));
    });

    expect(readHookState(rendered.container).generatedAt).toBe(
      initialSnapshot.generatedAt
    );
    expect(second).not.toHaveBeenCalled();

    await act(async () => {
      await refresh();
    });

    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    expect(readHookState(rendered.container).generatedAt).toBe(
      refreshedSnapshot.generatedAt
    );
  });

  it("pauses interval refreshes while hidden and restarts when visible", async () => {
    vi.useFakeTimers();
    let visibilityState: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibilityState
    );
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        createSnapshotResponse(refreshedSnapshot)
      );
    await renderHook({
      options: {
        fetcher,
        initialSnapshot,
        refreshIntervalMs: 1_000
      }
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fetcher).toHaveBeenCalledTimes(1);

    visibilityState = "hidden";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(fetcher).toHaveBeenCalledTimes(1);

    visibilityState = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(fetcher).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(fetcher).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("refreshes after visibility returns when earlier work is still active", async () => {
    let visibilityState: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibilityState
    );
    const preHideResponse = createDeferred<Response>();
    const postVisibleResponse = createDeferred<Response>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(preHideResponse.promise)
      .mockReturnValueOnce(postVisibleResponse.promise);
    let hookResult: UsePresenceResult | undefined;
    const rendered = await renderHook({
      onRender: (result) => {
        hookResult = result;
      },
      options: { fetcher, initialSnapshot }
    });
    let preHideRequest: Promise<void> | undefined;
    await act(async () => {
      preHideRequest = requireHookResult(hookResult).refresh();
      await Promise.resolve();
    });

    await act(async () => {
      visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      visibilityState = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(fetcher).toHaveBeenCalledOnce();

    await act(async () => {
      preHideResponse.resolve(createSnapshotResponse(refreshedSnapshot));
      await preHideRequest;
    });

    expect(fetcher).toHaveBeenCalledTimes(2);

    const postVisibleRequest = requireHookResult(hookResult).refresh();
    await act(async () => {
      postVisibleResponse.resolve(createSnapshotResponse(postVisibleSnapshot));
      await postVisibleRequest;
    });
    expect(readHookState(rendered.container).generatedAt).toBe(
      postVisibleSnapshot.generatedAt
    );
  });

  it("refreshes when the window regains focus", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      createSnapshotResponse(refreshedSnapshot)
    );
    await renderHook({ options: { fetcher, initialSnapshot } });

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("drops queued visibility work when the page hides again", async () => {
    let visibilityState: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibilityState
    );
    const response = createDeferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(response.promise);
    let hookResult: UsePresenceResult | undefined;
    await renderHook({
      onRender: (result) => {
        hookResult = result;
      },
      options: { fetcher, initialSnapshot }
    });
    let request: Promise<void> | undefined;
    await act(async () => {
      request = requireHookResult(hookResult).refresh();
      await Promise.resolve();
    });

    await act(async () => {
      visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      visibilityState = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      response.resolve(createSnapshotResponse(refreshedSnapshot));
      await request;
    });

    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("shares the return refresh when focus arrives before visibility", async () => {
    let visibilityState: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibilityState
    );
    const response = createDeferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(response.promise);
    const rendered = await renderHook({ options: { fetcher, initialSnapshot } });

    await act(async () => {
      visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      visibilityState = "visible";
      window.dispatchEvent(new Event("focus"));
    });

    expect(fetcher).toHaveBeenCalledOnce();

    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(fetcher).toHaveBeenCalledOnce();

    await act(async () => {
      response.resolve(createSnapshotResponse(refreshedSnapshot));
    });

    expect(fetcher).toHaveBeenCalledOnce();
    expect(readHookState(rendered.container).generatedAt).toBe(
      refreshedSnapshot.generatedAt
    );
  });

  it("shares endpoint revalidation with a consumer layout refresh", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () =>
      createSnapshotResponse(refreshedSnapshot)
    );
    const options = { fetcher, initialSnapshot };
    const rendered = await renderHook({
      endpoint: "/first",
      options,
      refreshOnLayout: true
    });

    await rendered.rerender({
      endpoint: "/second",
      options,
      refreshOnLayout: true
    });

    expect(fetcher.mock.calls.map(([input]) => input)).toEqual([
      "/first",
      "/second"
    ]);
  });

  it("shares active work across manual, timer, focus, and visibility refreshes", async () => {
    vi.useFakeTimers();
    const response = createDeferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(response.promise);
    let hookResult: UsePresenceResult | undefined;
    await renderHook({
      onRender: (result) => {
        hookResult = result;
      },
      options: {
        fetcher,
        initialSnapshot,
        refreshIntervalMs: 1_000
      }
    });

    let manualRefresh: Promise<void> | undefined;
    await act(async () => {
      manualRefresh = requireHookResult(hookResult).refresh();
      await vi.advanceTimersByTimeAsync(1_000);
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(fetcher).toHaveBeenCalledOnce();

    await act(async () => {
      response.resolve(createSnapshotResponse(refreshedSnapshot));
      await manualRefresh;
    });

    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("refreshes the current endpoint through a callback saved before a switch", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) =>
      createSnapshotResponse(input === "/first" ? initialSnapshot : refreshedSnapshot)
    );
    let hookResult: UsePresenceResult | undefined;
    const rendered = await renderHook({
      endpoint: "/first",
      options: { fetcher },
      onRender: (result) => {
        hookResult = result;
      }
    });
    const { refresh } = requireHookResult(hookResult);

    await rendered.rerender({ endpoint: "/second", options: { fetcher } });
    expect(readHookState(rendered.container).generatedAt).toBe(
      refreshedSnapshot.generatedAt
    );

    await act(async () => {
      await refresh();
    });

    expect(fetcher.mock.calls.map(([input]) => input)).toEqual([
      "/first",
      "/second",
      "/second"
    ]);
    expect(readHookState(rendered.container).generatedAt).toBe(
      refreshedSnapshot.generatedAt
    );
  });

  it("does not let an obsolete request replace a newer endpoint result", async () => {
    const firstResponse = createDeferred<Response>();
    const secondResponse = createDeferred<Response>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation((input) =>
      input === "/first" ? firstResponse.promise : secondResponse.promise
    );
    let hookResult: UsePresenceResult | undefined;
    const onRender = (result: UsePresenceResult) => {
      hookResult = result;
    };
    const options = {
      fetcher,
      initialSnapshot,
      revalidateOnMount: true
    };
    const rendered = await renderHook({
      endpoint: "/first",
      onRender,
      options
    });
    const firstRequest = requireHookResult(hookResult).refresh();

    await rendered.rerender({
      endpoint: "/second",
      onRender,
      options
    });
    const secondRequest = requireHookResult(hookResult).refresh();
    expect(fetcher).toHaveBeenCalledTimes(2);

    await act(async () => {
      secondResponse.resolve(createSnapshotResponse(refreshedSnapshot));
      await secondRequest;
    });
    expect(readHookState(rendered.container).generatedAt).toBe(
      refreshedSnapshot.generatedAt
    );

    await act(async () => {
      firstResponse.resolve(createSnapshotResponse(initialSnapshot));
      await firstRequest;
    });
    expect(readHookState(rendered.container).generatedAt).toBe(
      refreshedSnapshot.generatedAt
    );
  });

  it("drops queued visibility work when the endpoint changes", async () => {
    let visibilityState: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibilityState
    );
    const firstResponse = createDeferred<Response>();
    const secondResponse = createDeferred<Response>();
    let firstEndpointCalls = 0;
    const fetcher = vi.fn<typeof fetch>().mockImplementation((input) => {
      if (input === "/first") {
        firstEndpointCalls += 1;
        return firstEndpointCalls === 1
          ? firstResponse.promise
          : Promise.resolve(createSnapshotResponse(initialSnapshot));
      }

      return secondResponse.promise;
    });
    let hookResult: UsePresenceResult | undefined;
    const onRender = (result: UsePresenceResult) => {
      hookResult = result;
    };
    const options = { fetcher, initialSnapshot };
    const rendered = await renderHook({
      endpoint: "/first",
      onRender,
      options
    });
    let firstRequest: Promise<void> | undefined;
    await act(async () => {
      firstRequest = requireHookResult(hookResult).refresh();
      await Promise.resolve();
    });

    await act(async () => {
      visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      visibilityState = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await rendered.rerender({
      endpoint: "/second",
      onRender,
      options
    });

    expect(fetcher.mock.calls.map(([input]) => input)).toEqual([
      "/first",
      "/second"
    ]);

    const secondRequest = requireHookResult(hookResult).refresh();
    await act(async () => {
      secondResponse.resolve(createSnapshotResponse(postVisibleSnapshot));
      await secondRequest;
    });

    await act(async () => {
      firstResponse.resolve(createSnapshotResponse(initialSnapshot));
      await firstRequest;
      await Promise.resolve();
    });

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(readHookState(rendered.container).generatedAt).toBe(
      postVisibleSnapshot.generatedAt
    );
  });

  it("keeps current visibility work queued when an obsolete request settles", async () => {
    let visibilityState: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibilityState
    );
    const firstResponse = createDeferred<Response>();
    const secondResponse = createDeferred<Response>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(firstResponse.promise)
      .mockReturnValueOnce(secondResponse.promise)
      .mockResolvedValueOnce(createSnapshotResponse(postVisibleSnapshot));
    let hookResult: UsePresenceResult | undefined;
    const onRender = (result: UsePresenceResult) => {
      hookResult = result;
    };
    const options = { fetcher, initialSnapshot, revalidateOnMount: true };
    const rendered = await renderHook({
      endpoint: "/first",
      onRender,
      options
    });
    const firstRequest = requireHookResult(hookResult).refresh();

    await act(async () => {
      visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      visibilityState = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await rendered.rerender({ endpoint: "/second", onRender, options });
    const secondRequest = requireHookResult(hookResult).refresh();

    await act(async () => {
      visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      visibilityState = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      firstResponse.resolve(createSnapshotResponse(initialSnapshot));
      await firstRequest;
      secondResponse.resolve(createSnapshotResponse(refreshedSnapshot));
      await secondRequest;
    });

    expect(fetcher.mock.calls.map(([input]) => input)).toEqual([
      "/first",
      "/second",
      "/second"
    ]);
    expect(readHookState(rendered.container).generatedAt).toBe(
      postVisibleSnapshot.generatedAt
    );
  });

  it("allows a retry after a fetcher throws before returning a promise", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => {
        throw new Error("The fetcher failed before starting.");
      })
      .mockResolvedValueOnce(createSnapshotResponse(refreshedSnapshot));
    let hookResult: UsePresenceResult | undefined;
    const rendered = await renderHook({
      onRender: (result) => {
        hookResult = result;
      },
      options: { fetcher }
    });

    expect(readHookState(rendered.container).status).toBe("error");

    await act(async () => {
      await requireHookResult(hookResult).refresh();
    });

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(readHookState(rendered.container)).toEqual({
      generatedAt: refreshedSnapshot.generatedAt,
      status: "success"
    });
  });

  it("aborts active work and removes matching lifecycle listeners on unmount", async () => {
    vi.useFakeTimers();
    const addDocumentListener = vi.spyOn(document, "addEventListener");
    const removeDocumentListener = vi.spyOn(document, "removeEventListener");
    const addWindowListener = vi.spyOn(window, "addEventListener");
    const removeWindowListener = vi.spyOn(window, "removeEventListener");
    const response = createDeferred<Response>();
    let requestSignal: AbortSignal | null | undefined;
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
      requestSignal = init?.signal;
      return response.promise;
    });
    let hookResult: UsePresenceResult | undefined;
    const rendered = await renderHook({
      onRender: (result) => {
        hookResult = result;
      },
      options: {
        fetcher,
        initialSnapshot,
        refreshIntervalMs: 1_000
      }
    });
    const request = requireHookResult(hookResult).refresh();
    const focusListener = addWindowListener.mock.calls.find(
      ([eventType]) => eventType === "focus"
    )?.[1];
    const visibilityListener = addDocumentListener.mock.calls.find(
      ([eventType]) => eventType === "visibilitychange"
    )?.[1];

    if (!focusListener || !visibilityListener) {
      throw new Error("The hook did not register its lifecycle listeners.");
    }

    await rendered.unmount();

    expect(requestSignal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(removeWindowListener).toHaveBeenCalledWith("focus", focusListener);
    expect(removeDocumentListener).toHaveBeenCalledWith(
      "visibilitychange",
      visibilityListener
    );

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(5_000);
      response.resolve(createSnapshotResponse(refreshedSnapshot));
      await request;
    });

    expect(fetcher).toHaveBeenCalledOnce();
  });
});
