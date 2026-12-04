export function keyShape(key: string | undefined) {
  if (!key) return "missing";
  if (/^AIza[\w-]{35}$/.test(key)) return "ok";
  if (/^AQ\.[\w.-]{20,}$/.test(key)) return "ok";
  if (/^\s|\s$|^["']|["']$/.test(key)) return "has extra spaces or quotes around it";
  return `has an unexpected shape (${key.length} characters, and it does not start with "AIza" or "AQ.")`;
}

export async function checkGeminiKey(key: string | undefined, fetchImpl: typeof fetch = fetch) {
  const shape = keyShape(key);
  if (shape === "missing") return { ok: false, message: "GOOGLE_GENERATIVE_AI_API_KEY is not set in .env." };
  try {
    const response = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", {
      headers: { "x-goog-api-key": key as string },
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok) return { ok: true, message: "Gemini key accepted." };
    const body = await response.text().catch(() => "");
    const reason = /API_KEY_INVALID|API key not valid/i.test(body) ? "Google says the key is not valid" : `Google answered ${response.status}`;
    return { ok: false, message: `${reason}.${shape === "ok" ? "" : ` The key in .env ${shape}.`} Copy the full key again from Google AI Studio into .env, with no spaces or quotes, then restart.` };
  } catch {
    return { ok: true, message: "Could not reach Google to check the key (offline?)." };
  }
}

export function groqKeyShape(key: string | undefined) {
  if (!key) return "missing";
  if (/^gsk_[A-Za-z0-9]{20,}$/.test(key)) return "ok";
  if (/^\s|\s$|^["']|["']$/.test(key)) return "has extra spaces or quotes around it";
  return `has an unexpected shape (${key.length} characters, and it does not start with "gsk_")`;
}

export async function checkGroqKey(key: string | undefined, wanted: string[] = [], fetchImpl: typeof fetch = fetch) {
  const shape = groqKeyShape(key);
  if (shape === "missing") return { ok: false, message: "GROQ_API_KEY is not set in .env." };
  try {
    const response = await fetchImpl("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(6000),
    });
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: `Groq says the key is not valid.${shape === "ok" ? "" : ` The key in .env ${shape}.`} Copy the full key again from the Groq console into .env, with no spaces or quotes, then restart.` };
    }
    if (!response.ok) return { ok: false, message: `Groq answered ${response.status}.` };
    const data: any = await response.json().catch(() => null);
    const ids: string[] = Array.isArray(data?.data) ? data.data.map((m: any) => String(m.id)) : [];
    const missing = ids.length ? wanted.filter((name) => !ids.includes(name)) : [];
    if (missing.length) return { ok: true, models: ids, message: `Groq key accepted, but these models are not available to it: ${missing.join(", ")}. Set GROQ_MODEL / GROQ_TRANSCRIBE_MODEL in .env to one from the Groq console.` };
    return { ok: true, models: ids, message: "Groq key accepted." };
  } catch {
    return { ok: true, message: "Could not reach Groq to check the key (offline?)." };
  }
}

const chatPreference = ["openai/gpt-oss-120b", "llama-3.3-70b-versatile", "openai/gpt-oss-20b", "meta-llama/llama-4-scout-17b-16e-instruct", "qwen/qwen3-32b", "llama-3.1-8b-instant"];
const notChat = /whisper|tts|guard|orpheus|embed|playai|safeguard|compound/i;

export function pickGroqModels(ids: string[], chat: string, transcribe: string, fallback: string) {
  const chosenChat = ids.includes(chat) ? chat : (chatPreference.find((m) => ids.includes(m)) ?? ids.find((m) => !notChat.test(m)) ?? chat);
  const whisper = ids.filter((m) => /whisper/i.test(m));
  const chosenTranscribe = ids.includes(transcribe) ? transcribe : (whisper.find((m) => !/turbo/i.test(m)) ?? whisper[0] ?? transcribe);
  const chosenFallback = ids.includes(fallback) && fallback !== chosenTranscribe ? fallback : (whisper.find((m) => m !== chosenTranscribe) ?? fallback);
  return { chat: chosenChat, transcribe: chosenTranscribe, fallback: chosenFallback };
}

export function tavilyKeyShape(key: string | undefined) {
  if (!key) return "missing";
  if (/^tvly-[A-Za-z0-9_-]{16,}$/.test(key)) return "ok";
  if (/^\s|\s$|^["']|["']$/.test(key)) return "has extra spaces or quotes around it";
  return `has an unexpected shape (${key.length} characters, and it does not start with "tvly-")`;
}

export async function checkTavilyKey(key: string | undefined, fetchImpl: typeof fetch = fetch) {
  const shape = tavilyKeyShape(key);
  if (shape === "missing") return { ok: false, message: "TAVILY_API_KEY is not set in .env." };
  try {
    const response = await fetchImpl("https://api.tavily.com/usage", {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(6000),
    });
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: `Tavily says the key is not valid.${shape === "ok" ? "" : ` The key in .env ${shape}.`} Copy the full key again from the Tavily dashboard into .env, with no spaces or quotes, then restart.` };
    }
    if (response.status === 429) return { ok: true, message: "Tavily key accepted (the service is rate limiting right now)." };
    if (response.status === 432 || response.status === 433) return { ok: false, message: "Tavily key is valid but its plan limit has been reached." };
    if (!response.ok) return { ok: true, message: `Could not confirm the Tavily key (status ${response.status}).` };
    const data: any = await response.json().catch(() => null);
    const used = data?.key?.usage ?? data?.account?.plan_usage;
    const limit = data?.key?.limit ?? data?.account?.plan_limit;
    const detail = typeof used === "number" ? ` ${used}${typeof limit === "number" ? ` of ${limit}` : ""} credits used this cycle.` : "";
    return { ok: true, message: `Tavily key accepted.${detail}` };
  } catch {
    return { ok: true, message: "Could not reach Tavily to check the key (offline?)." };
  }
}
