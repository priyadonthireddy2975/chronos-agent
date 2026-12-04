import { createAttachmentCard } from "./attachment-card.js";
import { copyText, createActions } from "./actions.js";
import { createComposer } from "./composer.js";
import { iconButton, label, setIcon } from "./icons.js";
import { renderAnswer } from "./render.js";
import { createSpeaker } from "./speaker.js";

const log = document.getElementById("log");
const list = document.getElementById("list");
const autoRead = document.getElementById("autoread");
const formEl = document.getElementById("form");
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    return null;
  }
  return null;
}

const params = new URLSearchParams(location.search);
let profile = (params.get("profile") || store("chronos.profile") || "default").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40) || "default";
store("chronos.profile", profile);

let conversationId = null;
let lastUser = null;
let limits = { attachmentChars: 100000, attachmentCount: 5, messageChars: 4000, pdfBytes: 15 * 1024 * 1024 };
const streams = new Map();
const voiceLanguages = new Set(["te"]);
const speaker = createSpeaker(window, {
  languages: voiceLanguages,
  enabled: () => limits.naturalVoice !== false,
  fetchAudio: async (text, signal) => {
    const response = await fetch("/api/speak", { method: "POST", headers: headers(), body: JSON.stringify({ text }), signal });
    if (!response.ok) throw new Error(`speech ${response.status}`);
    return response.blob();
  },
});

autoRead.checked = store("chronos.autoread") === "1";
autoRead.disabled = !speaker.supported;
autoRead.addEventListener("change", () => {
  store("chronos.autoread", autoRead.checked ? "1" : "0");
  if (!autoRead.checked) speaker.stop();
});

const composer = createComposer({
  transcribe: async (wav) => {
    const response = await fetch("/api/transcribe", { method: "POST", headers: { ...headers(), "Content-Type": "audio/wav" }, body: wav });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Transcription failed. Try again.");
    return data.text || "";
  },
  form: document.getElementById("form"),
  store: { get: (key) => store(key), set: (key, value) => store(key, value) },
  limits: () => limits,
  onSubmit: (payload) => {
    if (streams.has(conversationId)) return;
    ask(conversationId, payload);
  },
});

fetch("/api/limits")
  .then((r) => r.json())
  .then((data) => {
    limits = { ...limits, ...data };
    if (Array.isArray(data.voiceLanguages)) {
      voiceLanguages.clear();
      data.voiceLanguages.forEach((code) => voiceLanguages.add(code));
    }
  })
  .catch(() => {});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !composer.dictation.active && speaker.status !== "idle") speaker.stop();
});
window.addEventListener("pagehide", () => {
  speaker.stop();
  composer.destroy();
});

function headers() {
  return { "Content-Type": "application/json", "x-profile": profile };
}

function newId() {
  return crypto.randomUUID();
}

function updateSend() {
  composer.setBusy(streams.has(conversationId));
}

function addMessage(role, text) {
  const el = document.createElement("div");
  el.className = "msg " + role;
  el.textContent = text;
  log.appendChild(el);
  log.scrollTop = log.scrollHeight;
  return el;
}

function addUserMessage(text, attachments) {
  const list = attachments || [];
  const el = document.createElement("div");
  el.className = "msg user";
  list.forEach((item) => el.appendChild(createAttachmentCard({ text: item })));
  if (text) {
    const body = document.createElement("div");
    body.className = "user-text";
    body.textContent = text;
    el.appendChild(body);
  }
  log.appendChild(el);

  const bar = document.createElement("div");
  bar.className = "actions user-actions";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Message actions");
  const copy = iconButton("copy", "Copy message", async () => {
    const ok = await copyText([text, ...list].filter(Boolean).join("\n\n"));
    setIcon(copy, ok ? "check" : "copy");
    label(copy, ok ? "Copied" : "Copy failed");
    setTimeout(() => {
      setIcon(copy, "copy");
      label(copy, "Copy message");
    }, 1500);
  });
  const edit = iconButton("edit", "Edit and send again", () => {
    if (composer.load(text || "", list)) composer.say("Edit it, then send. It goes out as a new message.");
  });
  bar.append(copy, edit);
  el.after(bar);
  log.scrollTop = log.scrollHeight;
  return el;
}

function refreshRegenerate() {
  const all = log.querySelectorAll(".actions .regen");
  all.forEach((button, i) => {
    button.hidden = i !== all.length - 1 || streams.has(conversationId) || !lastUser;
  });
}

function finishAnswer(bubble, text, sources, id) {
  const plain = renderAnswer(bubble, text, sources);
  const bar = createActions({
    text: plain,
    speaker,
    hint: () => composer.hint(),
    onRegenerate: () => {
      if (lastUser && !streams.has(conversationId)) ask(conversationId, lastUser);
    },
    onNotice: (message) => composer.say(message),
  });
  bubble.after(bar);
  refreshRegenerate();
  return { plain, bar };
}

function showEmpty() {
  log.textContent = "";
  const empty = document.createElement("div");
  empty.className = "empty";
  empty.textContent = "Ask a question. Chronos can search the web and remembers earlier conversations.";
  log.appendChild(empty);
}

function attachStream(id, shown) {
  const stream = streams.get(id);
  if (!stream) return;
  const empty = log.querySelector(".empty");
  if (empty) empty.remove();
  const last = shown[shown.length - 1];
  if (!last || last.role !== "user" || last.content !== stream.question) addUserMessage(stream.question, stream.attachments);
  stream.statusEl = addMessage("status", stream.status);
  stream.bubble = addMessage("assistant", stream.answer);
}

async function loadConversation(id) {
  speaker.stop();
  conversationId = id;
  lastUser = null;
  store("chronos.conversation", id);
  history.replaceState(null, "", "#c=" + id);
  log.textContent = "";
  let shown = [];
  try {
    const response = await fetch("/api/conversations/" + id, { headers: headers() });
    const data = await response.json();
    if (conversationId !== id) return;
    shown = data.messages;
    if (!shown.length && !streams.has(id)) showEmpty();
    shown.forEach((m) => {
      if (m.role === "user") {
        addUserMessage(m.content, m.attachments);
        lastUser = { message: m.content, attachments: m.attachments || [] };
      } else {
        const bubble = addMessage("assistant", m.content);
        finishAnswer(bubble, m.content, m.sources, id);
      }
    });
  } catch {
    if (conversationId !== id) return;
    if (!streams.has(id)) showEmpty();
  }
  attachStream(id, shown);
  updateSend();
  refreshRegenerate();
  await refreshList();
}

async function refreshList() {
  try {
    const response = await fetch("/api/conversations", { headers: headers() });
    const data = await response.json();
    list.textContent = "";
    data.conversations.forEach((c) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "item" + (c.id === conversationId ? " active" : "");
      button.textContent = c.title || "Conversation";
      const small = document.createElement("small");
      small.textContent = new Date(c.last_at).toLocaleString();
      if (streams.has(c.id)) {
        const live = document.createElement("span");
        live.className = "live";
        live.textContent = "  replying...";
        small.appendChild(live);
      }
      button.appendChild(small);
      button.addEventListener("click", () => {
        if (c.id !== conversationId) loadConversation(c.id);
      });
      list.appendChild(button);
    });
  } catch {}
}

function startNew() {
  speaker.stop();
  composer.stopDictation();
  conversationId = newId();
  lastUser = null;
  store("chronos.conversation", conversationId);
  history.replaceState(null, "", "#c=" + conversationId);
  showEmpty();
  updateSend();
  refreshList();
  composer.focus();
}

document.getElementById("new").addEventListener("click", startNew);

function visible(stream, id) {
  return conversationId === id && stream.bubble && stream.bubble.isConnected;
}

async function ask(id, payload, observer = {}) {
  const sentAt = performance.now();
  let firstWordLogged = false;
  lastUser = { message: payload.message, attachments: payload.attachments || [] };
  const stream = { question: payload.message, attachments: payload.attachments || [], answer: "", status: "Thinking…", bubble: null, statusEl: null, listed: false };
  streams.set(id, stream);
  const empty = log.querySelector(".empty");
  if (empty) empty.remove();
  addUserMessage(stream.question, stream.attachments);
  stream.statusEl = addMessage("status", "");
  stream.bubble = addMessage("assistant", "");
  updateSend();
  refreshRegenerate();

  const draw = () => {
    if (!visible(stream, id)) return;
    stream.statusEl.textContent = stream.status;
    if (stream.answer) stream.bubble.textContent = stream.answer;
    log.scrollTop = log.scrollHeight;
  };

  let sources = null;
  let errorText = "";
  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ message: payload.message, attachments: stream.attachments, conversationId: id, timezone, language: composer.language() }),
    });
    if (!response.ok) {
      let detail = "";
      try {
        detail = (await response.json()).error || "";
      } catch {}
      throw new Error(detail || `request failed (${response.status})`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop();
      for (const part of parts) {
        if (!part.startsWith("data: ")) continue;
        const event = JSON.parse(part.slice(6));
        if (!stream.listed) {
          stream.listed = true;
          refreshList();
        }
        if (event.type === "delta") {
          if (!firstWordLogged) {
            firstWordLogged = true;
            console.info(`[chronos] first word ${Math.round(performance.now() - sentAt)} ms after send`);
          }
          stream.answer += event.text;
          stream.status = "";
          observer.onDelta?.(event.text);
        } else if (event.type === "status") {
          stream.status = event.text;
          observer.onStatus?.(event.text);
        } else if (event.type === "final") {
          stream.answer = event.text;
          observer.onFinal?.(event.text);
        } else if (event.type === "sources") {
          sources = event.sources;
        } else if (event.type === "error") {
          errorText = "Error: " + event.message;
        }
        draw();
      }
    }
  } catch (error) {
    const message = error && error.message ? error.message : "request failed";
    errorText = /failed to fetch|networkerror|load failed/i.test(message)
      ? "Cannot reach the Chronos server. Check that npm run dev is still running in your terminal, then try again."
      : "Error: " + message;
  }

  streams.delete(id);
  if (visible(stream, id)) {
    stream.statusEl.remove();
    if (errorText) {
      stream.bubble.textContent = errorText;
    } else if (!stream.answer) {
      stream.bubble.textContent = "No reply received. Check the terminal running npm run dev.";
    } else {
      const { bar } = finishAnswer(stream.bubble, stream.answer, sources || [], id);
      if (autoRead.checked) bar.querySelector(".talk")?.click();
    }
    composer.focus();
  }
  updateSend();
  refreshRegenerate();
  refreshList();
  observer.onDone?.({ error: Boolean(errorText) || !stream.answer });
}

const fromHash = (location.hash.match(/^#c=([A-Za-z0-9_-]{8,80})$/) || [])[1];
loadConversation(fromHash || store("chronos.conversation") || newId());
