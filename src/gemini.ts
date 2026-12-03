import { createGoogleGenerativeAI } from "@ai-sdk/google";

const label = (url: string) => /models\/([^/:?]+):?([A-Za-z]*)/.exec(url)?.slice(1, 3).filter(Boolean).join(":") ?? "request";

export function timedFetchFor(name: string) {
  return async function timed(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) {
  const started = Date.now();
  const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  try {
    const response = await fetch(input, init);
    const ms = Date.now() - started;
    if (response.ok) {
      console.log(`${name} ${response.status} ${ms}ms until the first bytes (${label(target)})`);
    } else {
      const body = await response.clone().text().catch(() => "");
      console.error(`${name} ${response.status} after ${ms}ms (${label(target)}): ${body.replace(/\s+/g, " ").slice(0, 240)}`);
    }
    return response;
  } catch (error) {
    console.error(`${name} request failed after ${Date.now() - started}ms (${label(target)}):`, error instanceof Error ? error.message : error);
    throw error;
  }
  };
}

export const timedFetch = timedFetchFor("gemini");

export const google = createGoogleGenerativeAI({ fetch: timedFetch as typeof fetch });
