export class AppError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
const transientMessages: Record<string, string> = {
  P2024: "The app timed out waiting for a free database connection.",
  P1001: "The app could not reach the database.",
  P1002: "The database took too long to respond.",
  P1017: "The database closed the connection during the request.",
  ECONNRESET: "The connection to an upstream service was reset.",
  ECONNREFUSED: "An upstream service refused the app’s connection.",
  EAI_AGAIN: "The app could not resolve an upstream service’s network address.",
  ENETUNREACH: "The app could not reach an upstream service’s network.",
  ETIMEDOUT: "A network operation timed out.",
  UND_ERR_CONNECT_TIMEOUT:
    "The app timed out connecting to an upstream service.",
  UND_ERR_HEADERS_TIMEOUT: "An upstream service took too long to respond.",
  UND_ERR_BODY_TIMEOUT:
    "An upstream service stalled while sending its response.",
  UND_ERR_SOCKET: "The connection to an upstream service closed unexpectedly.",
  TimeoutError: "The request exceeded its time limit.",
  AbortError: "The request was interrupted before it finished.",
};
function transientCode(error: unknown) {
  const value = error as {
    name?: unknown;
    code?: unknown;
    errorCode?: unknown;
    cause?: { code?: unknown };
  };
  return [value?.code, value?.errorCode, value?.cause?.code, value?.name].find(
    (code): code is string =>
      typeof code === "string" && Object.hasOwn(transientMessages, code),
  );
}
export function transientError(error: unknown) {
  return Boolean(transientCode(error));
}
export function publicError(error: unknown) {
  if (error instanceof AppError)
    return { error: error.message, status: error.status };
  if (error instanceof Error && error.name === "ZodError")
    return {
      error: "Check the required fields and their formats.",
      status: 400,
    };
  const code = transientCode(error);
  if (code)
    return { error: `${transientMessages[code]} (${code})`, status: 503 };
  return {
    error:
      "This request could not finish. Check your connection and try again.",
    status: 500,
  };
}
export function retryablePullError(error: unknown, failures: number) {
  const value = error as { status?: number; message?: string };
  return (
    failures < 8 &&
    (value?.status === 429 ||
      [500, 503, 504].includes(value?.status ?? 0) ||
      (value?.status === 409 &&
        value?.message?.startsWith("This pull is busy")) ||
      (value?.status === undefined &&
        (error instanceof TypeError ||
          value?.message ===
            "The server did not return a valid response. Try again.")))
  );
}
