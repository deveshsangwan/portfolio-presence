import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from "react";
import { isPresenceSnapshot } from "./core/snapshot";
import type { PresenceSnapshot } from "./core/types";

export type PresenceHookStatus = "idle" | "loading" | "success" | "error";

export interface UsePresenceOptions {
  fetcher?: typeof fetch;
  initialSnapshot?: PresenceSnapshot;
  refreshIntervalMs?: number;
  revalidateOnMount?: boolean;
}

export interface UsePresenceResult {
  error: Error | null;
  refresh: () => Promise<void>;
  snapshot: PresenceSnapshot | null;
  status: PresenceHookStatus;
}

interface ActivePresenceRequest {
  controller: AbortController;
  promise: Promise<void>;
}

export function usePresence(
  endpoint = "/api/presence",
  options: UsePresenceOptions = {}
): UsePresenceResult {
  const [snapshot, setSnapshot] = useState<PresenceSnapshot | null>(
    () => options.initialSnapshot ?? null
  );
  const [error, setError] = useState<Error | null>(null);
  const [status, setStatus] = useState<PresenceHookStatus>(() =>
    options.initialSnapshot ? "success" : "idle"
  );
  const activeRequest = useRef<ActivePresenceRequest | null>(null);
  const isMounted = useRef(false);
  const mountPolicy = useRef({
    hasInitialSnapshot: options.initialSnapshot !== undefined,
    revalidateOnMount: options.revalidateOnMount === true
  });
  const pendingLifecycleRefresh = useRef<ActivePresenceRequest | null>(null);
  const currentEndpoint = useRef(endpoint);
  const currentFetcher = useRef(options.fetcher);
  const requestGeneration = useRef(0);

  const cancelActiveRequest = useCallback(() => {
    const request = activeRequest.current;

    if (!request) {
      return;
    }

    requestGeneration.current += 1;
    request.controller.abort();
    activeRequest.current = null;
  }, []);

  const refresh = useCallback(() => {
    if (!isMounted.current) {
      return Promise.resolve();
    }

    if (activeRequest.current) {
      return activeRequest.current.promise;
    }

    const requestEndpoint = currentEndpoint.current;
    const requestFetcher = currentFetcher.current;
    const controller = new AbortController();
    const generation = ++requestGeneration.current;
    const isCurrentRequest = () =>
      generation === requestGeneration.current && !controller.signal.aborted;

    setStatus((current) => (current === "success" ? current : "loading"));
    setError(null);

    const performRequest = async () => {
      try {
        const fetcher = requestFetcher ?? fetch;
        const response = await fetcher(requestEndpoint, {
          signal: controller.signal
        });

        if (!isCurrentRequest()) {
          return;
        }

        if (!response.ok) {
          throw new Error(`Presence request failed with ${response.status}.`);
        }

        const nextSnapshot: unknown = await response.json();

        if (!isCurrentRequest()) {
          return;
        }

        if (!isPresenceSnapshot(nextSnapshot)) {
          throw new Error("Presence response is not a valid snapshot.");
        }

        setSnapshot(nextSnapshot);
        setStatus("success");
      } catch (caught) {
        if (!isCurrentRequest()) {
          return;
        }

        const requestError =
          caught instanceof Error
            ? caught
            : new Error("Presence request failed.");

        setError(requestError);
        setStatus("error");
      } finally {
        if (activeRequest.current?.controller === controller) {
          activeRequest.current = null;
        }
      }
    };

    const promise = Promise.resolve().then(performRequest);

    activeRequest.current = { controller, promise };

    return promise;
  }, []);

  const queueLifecycleRefresh = useCallback(() => {
    const request = activeRequest.current;

    if (!request) {
      void refresh();
      return;
    }

    if (pendingLifecycleRefresh.current === request) {
      return;
    }

    pendingLifecycleRefresh.current = request;
    void request.promise.then(() => {
      if (pendingLifecycleRefresh.current !== request) {
        return;
      }

      pendingLifecycleRefresh.current = null;

      if (isMounted.current && document.visibilityState !== "hidden") {
        void refresh();
      }
    });
  }, [refresh]);

  useLayoutEffect(() => {
    isMounted.current = true;

    return () => {
      isMounted.current = false;
      pendingLifecycleRefresh.current = null;
      cancelActiveRequest();
    };
  }, [cancelActiveRequest]);

  // Inline fetchers change on every render, including renders caused by a response.
  useLayoutEffect(() => {
    currentFetcher.current = options.fetcher;
  }, [options.fetcher]);

  // Update request ownership before consumers can refresh in their layout effects.
  useLayoutEffect(() => {
    if (currentEndpoint.current !== endpoint) {
      currentEndpoint.current = endpoint;
      pendingLifecycleRefresh.current = null;
      cancelActiveRequest();
      void refresh();
      return;
    }

    if (
      !mountPolicy.current.hasInitialSnapshot ||
      mountPolicy.current.revalidateOnMount
    ) {
      void refresh();
    }
  }, [cancelActiveRequest, endpoint, refresh]);

  useEffect(() => {
    let interval: number | undefined;
    let wasPageHidden = document.visibilityState === "hidden";

    const stopInterval = () => {
      if (interval === undefined) {
        return;
      }

      window.clearInterval(interval);
      interval = undefined;
    };

    const startInterval = () => {
      stopInterval();

      if (!options.refreshIntervalMs || document.visibilityState === "hidden") {
        return;
      }

      interval = window.setInterval(() => {
        if (document.visibilityState === "hidden") {
          stopInterval();
          return;
        }

        void refresh();
      }, options.refreshIntervalMs);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        wasPageHidden = true;
        pendingLifecycleRefresh.current = null;
        stopInterval();
        return;
      }

      if (wasPageHidden) {
        wasPageHidden = false;
        queueLifecycleRefresh();
      } else {
        void refresh();
      }

      startInterval();
    };

    const handleFocus = () => {
      if (document.visibilityState === "hidden") {
        return;
      }

      if (wasPageHidden) {
        handleVisibilityChange();
        return;
      }

      void refresh();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleFocus);
    startInterval();

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleFocus);
      stopInterval();
    };
  }, [options.refreshIntervalMs, queueLifecycleRefresh, refresh]);

  return {
    error,
    refresh,
    snapshot,
    status
  };
}
