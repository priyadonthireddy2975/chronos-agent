function collect(error: unknown, depth = 0): string {
  if (!error || depth > 4) return "";
  if (typeof error === "string") return error;
  const e = error as { message?: unknown; statusCode?: unknown; status?: unknown; cause?: unknown; lastError?: unknown; responseBody?: unknown; code?: unknown };
  return [e.message, e.statusCode, e.status, e.code, typeof e.responseBody === "string" ? e.responseBody.slice(0, 300) : "", collect(e.lastError, depth + 1), collect(e.cause, depth + 1)]
    .filter((part) => part !== undefined && part !== "")
    .join(" ");
}

export function friendlyError(error: unknown) {
  const text = collect(error);
  if (/\b(401|403)\b|api key (?:not valid|expired|invalid)|API_KEY_INVALID|permission denied|unauthori[sz]ed/i.test(text)) {
    return "The AI service rejected its API key. Check the key in .env and restart the server.";
  }
  if (/\b429\b|quota|rate.?limit|RESOURCE_EXHAUSTED|too many requests/i.test(text)) {
    return "The AI service is rate limiting requests or its quota is used up. Wait a minute and try again.";
  }
  if (/EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|cannot connect|network|socket/i.test(text)) {
    return "Could not reach the AI service. Check your internet connection and try again.";
  }
  if (/timeout|timed out|aborted/i.test(text)) return "The AI service took too long to answer. Try again.";
  if (/\b5\d\d\b|overloaded|unavailable|internal error/i.test(text)) return "The AI service is having trouble right now. Try again in a moment.";
  if (/not found|\b404\b|model/i.test(text)) return "The configured AI model was not found. Check the model name in .env.";
  return "Something went wrong while answering. Try again.";
}

export function logLine(label: string, error: unknown) {
  const text = collect(error).replace(/\s+/g, " ").slice(0, 300);
  console.error(`${label}: ${text}`);
}
