const maxSeconds = 240;
const targetRate = 16000;

export function encodeWav(samples, sampleRate = targetRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const write = (offset, text) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  return buffer;
}

export async function blobToWav(blob, win = window) {
  const Context = win.AudioContext || win.webkitAudioContext;
  const context = new Context();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    const frames = Math.max(1, Math.ceil(decoded.duration * targetRate));
    const offline = new win.OfflineAudioContext(1, frames, targetRate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    return new win.Blob([encodeWav(rendered.getChannelData(0))], { type: "audio/wav" });
  } finally {
    context.close?.();
  }
}

export function cloudSupport(win = window) {
  if (!win.MediaRecorder || !win.navigator?.mediaDevices?.getUserMedia) return { ok: false, reason: "Recording is not supported in this browser." };
  if (win.isSecureContext === false) return { ok: false, reason: "Recording needs a secure page (https or localhost)." };
  return { ok: true };
}

export function createCloudDictation({ transcribe, onText, onState, onError, toWav = blobToWav, win = window }) {
  const support = cloudSupport(win);
  let state = "idle";
  let recorder = null;
  let stream = null;
  let chunks = [];
  let run = 0;
  let timer = 0;
  let discard = false;

  const set = (next) => {
    state = next;
    onState?.(next);
  };

  const release = () => {
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    recorder = null;
  };

  async function finish(mine, blob) {
    try {
      const wav = await toWav(blob, win);
      if (mine !== run) return;
      const text = await transcribe(wav);
      if (mine !== run) return;
      if (text) onText?.(text);
      else onError?.("Nothing was heard. Click the microphone and try again.");
    } catch (error) {
      if (mine !== run) return;
      onError?.(error?.message || "Transcription failed. Try again.");
    }
    if (mine === run) set("idle");
  }

  async function start() {
    if (!support.ok || state !== "idle") return;
    const mine = ++run;
    discard = false;
    try {
      stream = await win.navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      if (mine !== run) return;
      onError?.(error?.name === "NotFoundError" ? "No microphone was found. Connect one and try again." : "Microphone access is blocked. Allow it from the site settings next to the address bar, then try again.");
      return;
    }
    if (mine !== run) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    chunks = [];
    recorder = new win.MediaRecorder(stream);
    recorder.ondataavailable = (event) => {
      if (event.data?.size) chunks.push(event.data);
    };
    recorder.onstop = () => {
      const type = recorder?.mimeType || "audio/webm";
      const data = chunks;
      chunks = [];
      release();
      if (discard || mine !== run) return;
      if (!data.length) {
        set("idle");
        onError?.("Nothing was heard. Click the microphone and try again.");
        return;
      }
      set("working");
      finish(mine, new win.Blob(data, { type }));
    };
    recorder.start();
    timer = setTimeout(() => stop(), maxSeconds * 1000);
    set("listening");
  }

  function stop() {
    if (state !== "listening" || !recorder) return;
    if (recorder.state !== "inactive") recorder.stop();
  }

  function abort() {
    if (state === "idle") return;
    run++;
    discard = true;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    release();
    set("idle");
  }

  return {
    supported: support.ok,
    reason: support.reason,
    get active() {
      return state === "listening";
    },
    get busy() {
      return state === "working";
    },
    start,
    stop,
    abort,
    rebase() {},
  };
}
