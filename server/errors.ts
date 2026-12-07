export class BrowserError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly actionState:
      "not_started" | "completed" | "unknown" = "not_started",
  ) {
    super(message);
    this.name = "BrowserError";
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw new BrowserError("CANCELED", "The request was canceled.");
}

export function errorDetails(error: unknown): {
  code: string;
  message: string;
} {
  return {
    code:
      error instanceof Error && "code" in error
        ? String(error.code)
        : "INTERNAL_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
}
