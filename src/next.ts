import { eventError, publicEventError } from "./core/errors";
import type {
  ListeningInput,
  PlayedInput,
  PresenceCard,
  PresenceClient
} from "./core/types";
import { hasOptionalStrings, isJsonRecord, isRecord, withoutUndefined } from "./core/utils";
import { parseListeningTimestamp } from "./sources/listening";

export interface PresenceGetHandlerOptions {
  cacheControl?: string;
  headers?: HeadersInit;
}

export interface PlayedIngestHandlerOptions {
  headerName?: string;
  secret: string | string[];
}

export type ListeningIngestHandlerOptions = PlayedIngestHandlerOptions;

export function createPresenceGetHandler(
  presence: PresenceClient,
  options: PresenceGetHandlerOptions = {}
) {
  return async function GET() {
    const snapshot = await presence.getSnapshot();
    const headers = new Headers(options.headers);
    headers.set(
      "Cache-Control",
      options.cacheControl ?? "public, max-age=0, s-maxage=60, stale-while-revalidate=300"
    );

    return json(snapshot, { headers });
  };
}

export function createPlayedIngestHandler(
  presence: PresenceClient,
  options: PlayedIngestHandlerOptions
) {
  return createIngestHandler(options, (input) => presence.recordPlayed(parsePlayedInput(input)));
}

export function createListeningIngestHandler(
  presence: PresenceClient,
  options: ListeningIngestHandlerOptions
) {
  return createIngestHandler(options, (input) => {
    if (!isListeningInput(input)) {
      throw eventError("invalidListeningEvent");
    }

    if (typeof input.occurredAt === "string") {
      input.occurredAt = parseListeningTimestamp(input.occurredAt);
    }

    if (!presence.recordListening) {
      throw eventError("unsupportedListeningClient");
    }

    return presence.recordListening(input);
  });
}

function isListeningInput(input: unknown): input is ListeningInput {
  return (
    isRecord(input) &&
    typeof input.title === "string" &&
    typeof input.artist === "string" &&
    hasOptionalStrings(input, ["album", "occurredAt"])
  );
}

function parsePlayedInput(input: unknown): PlayedInput {
  if (!isRecord(input) || typeof input.title !== "string") {
    throw eventError("missingGameTitle");
  }

  const { metadata, occurredAt, ...fields } = input;

  // Existing game Shortcuts can send null for unfilled text fields.
  for (const key of ["device", "href", "platform", "source", "url"]) {
    if (typeof fields[key] !== "string") {
      delete fields[key];
    }
  }

  // The played source historically passed these values to the Date constructor.
  const timestamp = typeof occurredAt === "number" || occurredAt === null
    ? new Date(occurredAt ?? 0)
    : occurredAt;

  if (timestamp !== undefined && typeof timestamp !== "string" && !(timestamp instanceof Date)) {
    throw eventError("invalidTimestamp");
  }

  return withoutUndefined({
    ...fields,
    metadata: isJsonRecord(metadata) ? metadata : undefined,
    occurredAt: timestamp,
    title: input.title
  });
}

function createIngestHandler(
  options: PlayedIngestHandlerOptions,
  record: (input: unknown) => Promise<PresenceCard>
) {
  return async function POST(request: Request) {
    const token = tokenFromRequest(request, options.headerName);

    if (!matchesSecret(token, options.secret)) {
      return json(
        {
          error: {
            code: "unauthorized",
            message: "Unauthorized."
          }
        },
        { status: 401 }
      );
    }

    let input: unknown;

    try {
      input = await request.json();
    } catch {
      return json(
        { ok: false, error: { code: "invalid_request", message: "Invalid JSON." } },
        { status: 400 }
      );
    }

    try {
      const card = await record(input);

      return json(
        {
          card,
          ok: true
        },
        { status: 201 }
      );
    } catch (error) {
      const validationError = publicEventError(error);

      if (validationError) {
        return json({ ok: false, error: validationError }, { status: 400 });
      }

      return json(
        { ok: false, error: { code: "internal_error", message: "Could not record event." } },
        { status: 500 }
      );
    }
  };
}

function json(body: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");

  return new Response(JSON.stringify(body), {
    ...init,
    headers
  });
}

function matchesSecret(token: string | null, secret: string | string[]) {
  if (!token) {
    return false;
  }

  const secrets = Array.isArray(secret) ? secret : [secret];
  return secrets.some(
    (candidate) => typeof candidate === "string" && constantTimeEqual(token, candidate)
  );
}

function tokenFromRequest(request: Request, headerName = "authorization") {
  const customHeader = request.headers.get(headerName);

  if (headerName.toLowerCase() !== "authorization" && customHeader) {
    return customHeader;
  }

  const authorization = request.headers.get("authorization");

  if (!authorization) {
    return null;
  }

  const [scheme, token] = authorization.split(/\s+/, 2);

  if (scheme?.toLowerCase() !== "bearer" || !token) {
    return null;
  }

  return token;
}

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) {
    return false;
  }

  let mismatch = 0;

  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }

  return mismatch === 0;
}
