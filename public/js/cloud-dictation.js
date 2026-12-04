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

export function downsample(samples, from, to = targetRate) {
  if (from <= to) return samples;
  const ratio = from / to;
  const length = Math.floor(samples.length / ratio);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j];
    out[i] = sum / Math.max(1, end - start);
  }
  return out;
}

export function rmsOf(block) {
  let sum = 0;
  for (let i = 0; i < block.length; i++) sum += block[i] * block[i];
  return Math.sqrt(sum / Math.max(1, block.length));
}

function join(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Float32Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function createSegmenter({ rate, threshold = 0.004, minSpeech = 1.2, pause = 0.5, softCut = 5, dip = 0.2, longest = 20, preRoll = 0.25, idle = 4 }) {
  let chunks = [];
  let frames = 0;
  let speech = 0;
  let quiet = 0;
  let started = false;
  let floor = null;

  const limitFor = (level) => {
    if (floor === null) floor = Math.min(level, 0.01);
    else floor = level < floor ? level : floor + (level - floor) * 0.003;
    return Math.max(threshold, floor * 2.5);
  };

  const reset = () => {
    chunks = [];
    frames = 0;
    speech = 0;
    quiet = 0;
    started = false;
  };

  const emit = () => {
    const out = join(chunks);
    reset();
    return out;
  };

  return {
    feed(block) {
      const level = rmsOf(block);
      const loud = level > limitFor(level);
      if (!started) {
        chunks.push(block);
        frames += block.length;
        while (chunks.length > 1 && frames - chunks[0].length >= preRoll * rate) frames -= chunks.shift().length;
        if (!loud) return null;
        started = true;
        speech = block.length;
        quiet = 0;
        return null;
      }
      chunks.push(block);
      frames += block.length;
      if (loud) {
        speech += block.length;
        quiet = 0;
      } else {
        quiet += block.length;
      }
      if (speech >= minSpeech * rate && quiet >= pause * rate) return emit();
      if (frames >= softCut * rate && speech >= minSpeech * rate && quiet >= dip * rate) return emit();
      if (frames >= longest * rate) return emit();
      if (quiet >= idle * rate) return emit();
      return null;
    },
    flush() {
      if (started && speech >= 0.15 * rate) return emit();
      reset();
      return null;
    },
  };
}

export function cloudSupport(win = window) {
  const Context = win.AudioContext || win.webkitAudioContext;
  if (!Context || !win.navigator?.mediaDevices?.getUserMedia) return { ok: false, reason: "Recording is not supported in this browser." };
  if (win.isSecureContext === false) return { ok: false, reason: "Recording needs a secure page (https or localhost)." };
  return { ok: true, Context };
}

function closeContext(context) {
  try {
    Promise.resolve(context?.close?.()).catch(() => {});
  } catch {}
}

export function createCloudDictation({ transcribe, onText, onState, onError, onLevel, watchdogMs = 2500, win = window }) {
  const support = cloudSupport(win);
  let state = "idle";
  let run = 0;
  let stream = null;
  let context = null;
  let node = null;
  let source = null;
  let sink = null;
  let segmenter = null;
  let rate = 48000;
  let timer = 0;
  let jobs = [];
  let emitted = 0;
  let texts = [];
  let pending = 0;
  let failed = false;
  let stopped = false;
  let heard = false;
  let warned = false;
  let seen = 0;
  let callbacks = 0;
  let peak = 0;
  let recorded = [];
  let recordedFrames = 0;
  let watchdog = 0;

  const set = (next) => {
    state = next;
    onState?.(next);
  };

  const teardown = () => {
    clearTimeout(timer);
    clearTimeout(watchdog);
    try {
      if (node) node.onaudioprocess = null;
      node?.disconnect();
      source?.disconnect();
      sink?.disconnect();
    } catch {}
    stream?.getTracks().forEach((track) => track.stop());
    closeContext(context);
    node = source = sink = stream = context = null;
  };

  const settle = (mine) => {
    if (mine !== run || !stopped || pending > 0) return;
    if (!texts.length && !failed) onError?.(jobs.length ? "Nothing was heard in the recording. Click the microphone and try again." : "Nothing was heard. Check that your microphone is not muted and speak a little closer, then try again.");
    set("idle");
  };

  const submit = (mine, segment) => {
    const small = downsample(segment, rate);
    let top = 0;
    for (let i = 0; i < small.length; i++) top = Math.max(top, Math.abs(small[i]));
    const gain = top > 0.0005 ? Math.min(20, 0.7 / top) : 1;
    const level = gain === 1 ? small : small.map((v) => v * gain);
    const wav = new win.Blob([encodeWav(level, Math.min(rate, targetRate))], { type: "audio/wav" });
    const job = { done: false, text: "" };
    jobs.push(job);
    pending++;
    Promise.resolve()
      .then(() => transcribe(wav))
      .then((text) => {
        job.text = String(text || "").trim();
      })
      .catch((error) => {
        if (mine !== run) return;
        if (!failed) onError?.(error?.message || "Transcription failed. Try again.");
        failed = true;
      })
      .finally(() => {
        if (mine !== run) return;
        job.done = true;
        pending--;
        let changed = false;
        while (emitted < jobs.length && jobs[emitted].done) {
          if (jobs[emitted].text) {
            texts.push(jobs[emitted].text);
            changed = true;
          }
          emitted++;
        }
        if (changed) onText?.(texts.join(" "));
        settle(mine);
      });
  };

  async function start() {
    if (!support.ok || state !== "idle") return;
    state = "starting";
    const mine = ++run;
    jobs = [];
    emitted = 0;
    texts = [];
    pending = 0;
    failed = false;
    stopped = false;
    heard = false;
    warned = false;
    seen = 0;
    callbacks = 0;
    peak = 0;
    recorded = [];
    recordedFrames = 0;
    context = new support.Context();
    Promise.resolve(context.resume?.()).catch(() => {});
    let media;
    try {
      media = await win.navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      if (mine !== run) return;
      closeContext(context);
      context = null;
      state = "idle";
      onError?.(error?.name === "NotFoundError" ? "No microphone was found. Connect one and try again." : "Microphone access is blocked. Allow it from the site settings next to the address bar, then try again.");
      return;
    }
    if (mine !== run) {
      media.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = media;
    if (context.state === "suspended") await Promise.resolve(context.resume?.()).catch(() => {});
    if (mine !== run || !context) return;
    rate = context.sampleRate;
    segmenter = createSegmenter({ rate });
    source = context.createMediaStreamSource(stream);
    node = context.createScriptProcessor(2048, 1, 1);
    sink = context.createGain();
    sink.gain.value = 0;
    node.onaudioprocess = (event) => {
      if (mine !== run || state !== "listening") return;
      const block = new Float32Array(event.inputBuffer.getChannelData(0));
      callbacks++;
      const level = rmsOf(block);
      peak = Math.max(peak, level);
      if (recordedFrames < rate * 90) {
        recorded.push(block);
        recordedFrames += block.length;
      }
      onLevel?.(Math.min(1, Math.sqrt(level) * 3));
      heard ||= level > 0.003;
      seen += block.length;
      if (!heard && !warned && seen > rate * 3) {
        warned = true;
        const track = stream?.getAudioTracks?.()?.[0];
        const label = track?.label ? ` The browser is using "${track.label}"${track.muted ? " and reports it as muted" : ""}.` : "";
        onError?.(`I cannot hear any sound. Check that the right microphone is selected and not muted.${label}`);
      }
      const segment = segmenter.feed(block);
      if (segment) submit(mine, segment);
    };
    source.connect(node);
    node.connect(sink);
    sink.connect(context.destination);
    timer = setTimeout(() => stop(), maxSeconds * 1000);
    watchdog = setTimeout(() => {
      if (mine !== run || state !== "listening" || callbacks > 0) return;
      onError?.("The browser is not delivering microphone audio. Reload the page, allow the microphone, or pick English, Hindi or Telugu to use the browser's own dictation.");
      abort();
    }, watchdogMs);
    set("listening");
  }

  function stop() {
    if (state === "starting") {
      abort();
      return;
    }
    if (state !== "listening") return;
    const mine = run;
    let last = segmenter?.flush();
    if (!last && jobs.length === 0 && recordedFrames >= 0.4 * rate && peak > 0.0008) last = join(recorded);
    console.info(`[chronos] recording: ${(recordedFrames / rate).toFixed(1)}s, loudest ${peak.toFixed(4)}, sent ${last ? "everything" : `${jobs.length} part(s)`}`);
    stopped = true;
    teardown();
    if (last) submit(mine, last);
    if (pending > 0) set("working");
    else settle(mine);
  }

  function abort() {
    if (state === "idle") return;
    run++;
    teardown();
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
    get starting() {
      return state === "starting";
    },
    start,
    stop,
    abort,
    rebase() {},
  };
}
