export class RuntimeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RuntimeError";
    this.code = code;
  }
}

export function fail(code, message) {
  throw new RuntimeError(code, message);
}

export function publicError(error) {
  return {
    code:
      error instanceof RuntimeError ? error.code : "BROWSER_OPERATION_FAILED",
    message: String(error?.message || "Browser operation failed").slice(
      0,
      4000,
    ),
  };
}

export function boundedInteger(value, fallback, min, max) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max)
    fail("INVALID_INPUT", "Invalid numeric limit.");
  return value;
}
