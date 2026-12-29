export class PresenceError extends Error {
  code: string;
  status?: number;

  constructor(message: string, options: { code: string; status?: number }) {
    super(message);
    this.name = "PresenceError";
    this.code = options.code;

    if (options.status !== undefined) {
      this.status = options.status;
    }
  }
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  return "Unknown error";
}

// The root and /next bundles have separate copies of PresenceError.
const eventErrorReason = Symbol.for("portfolio-presence.eventErrorReason");

const eventErrors = {
  unsupportedPlayingSource: {
    code: "recording_not_supported",
    message: "The playing source does not support recording."
  },
  unsupportedListeningSource: {
    code: "recording_not_supported",
    message: "The listening source does not support recording."
  },
  invalidTimestamp: {
    code: "invalid_timestamp",
    message: "Invalid timestamp."
  },
  missingTrack: {
    code: "listening_track_required",
    message: "Track title and artist are required."
  },
  missingGameTitle: {
    code: "played_title_required",
    message: "Game title is required."
  },
  invalidListeningEvent: {
    code: "invalid_request",
    message: "Invalid listening event."
  },
  unsupportedListeningClient: {
    code: "recording_not_supported",
    message: "The client does not support listening events."
  }
};

export function eventError(reason: keyof typeof eventErrors) {
  const { code, message } = eventErrors[reason];

  return Object.assign(new PresenceError(message, { code, status: 400 }), {
    [eventErrorReason]: reason
  });
}

export function publicEventError(error: unknown) {
  if (!(error instanceof Error) || !(eventErrorReason in error)) {
    return undefined;
  }

  return Object.entries(eventErrors).find(([reason]) => reason === error[eventErrorReason])?.[1];
}
