import { joinPieces } from "./attachments.js";

const messages = {
  "not-allowed": "Microphone access is blocked. Allow it from the site settings next to the address bar, then try again.",
  "service-not-allowed": "Microphone access is blocked. Allow it from the site settings next to the address bar, then try again.",
  "audio-capture": "No microphone was found. Connect one and try again.",
  network: "Voice input could not reach the browser's speech service. It needs an internet connection.",
  "no-speech": "Nothing was heard. Click the microphone and try again.",
  "language-not-supported": "This browser cannot transcribe your language.",
};

export function dictationSupport(win = window) {
  const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
  if (!Ctor) return { ok: false, reason: "Voice input is not supported in this browser. Chrome, Edge and Safari support it." };
  if (win.isSecureContext === false) return { ok: false, reason: "Voice input needs a secure page (https or localhost)." };
  return { ok: true, Ctor };
}

export function createDictation({ onText, onState, onError, getLang, win = window }) {
  const support = dictationSupport(win);
  let recognition = null;
  let state = "idle";
  let skip = 0;
  let seen = 0;
  let wanted = false;
  let carry = "";
  let latest = "";
  let restarts = 0;
  const maxRestarts = 5;

  const set = (next) => {
    if (state === next) return;
    state = next;
    onState?.(next);
  };

  const release = () => {
    if (!recognition) return;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    recognition.onstart = null;
    recognition = null;
  };

  function open() {
    let instance;
    try {
      instance = new support.Ctor();
    } catch {
      onError?.("Voice input could not start in this browser.");
      return false;
    }
    recognition = instance;
    skip = 0;
    seen = 0;
    instance.lang = getLang?.() || win.navigator?.language || "en-US";
    instance.continuous = true;
    instance.interimResults = true;
    instance.maxAlternatives = 1;
    instance.onstart = () => set("listening");
    instance.onresult = (event) => {
      seen = event.results.length;
      restarts = 0;
      const finals = [];
      const interims = [];
      for (let i = skip; i < event.results.length; i++) {
        const result = event.results[i];
        (result.isFinal ? finals : interims).push(result[0].transcript);
      }
      latest = joinPieces([carry, ...finals, ...interims]);
      onText?.(latest);
    };
    instance.onerror = (event) => {
      const code = event.error;
      if (code === "aborted" || code === "no-speech") return;
      wanted = false;
      onError?.(messages[code] || `Voice input stopped (${code}).`, code);
    };
    instance.onend = () => {
      release();
      if (wanted && restarts < maxRestarts) {
        restarts++;
        carry = latest;
        if (open()) return;
      }
      wanted = false;
      set("idle");
    };
    try {
      instance.start();
    } catch {
      release();
      wanted = false;
      set("idle");
      onError?.("Voice input could not start. Try again.");
      return false;
    }
    return true;
  }

  function start() {
    if (!support.ok || state !== "idle") return false;
    wanted = true;
    carry = "";
    latest = "";
    restarts = 0;
    set("starting");
    return open();
  }

  function stop() {
    wanted = false;
    if (recognition && state !== "idle") {
      try {
        recognition.stop();
      } catch {
        abort();
      }
    }
  }

  function abort() {
    wanted = false;
    if (!recognition) {
      set("idle");
      return;
    }
    const current = recognition;
    release();
    try {
      current.abort();
    } catch {}
    set("idle");
  }

  function rebase() {
    skip = seen;
    carry = "";
    latest = "";
  }

  return {
    supported: support.ok,
    reason: support.ok ? "" : support.reason,
    get state() {
      return state;
    },
    get active() {
      return state !== "idle";
    },
    start,
    stop,
    abort,
    rebase,
  };
}
