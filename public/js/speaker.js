import { describeMissing, detectLanguage, speechLocale } from "./languages.js";
import { chunkForSpeech, pickVoice, speakable } from "./speakable.js";

const CLOUD_CHUNK = 450;

export function createSpeaker(win = window, cloud = null) {
  const synth = win.speechSynthesis;
  const Utterance = win.SpeechSynthesisUtterance;
  const supported = Boolean(synth && Utterance);
  let current = null;
  let status = "idle";
  let run = 0;

  const cloudOn = () => Boolean(cloud && cloud.enabled() && win.Audio);
  const cloudCode = (code) => Boolean(code && cloud && cloud.languages.has(code));

  function releaseAudio(session) {
    session.aborter?.abort();
    session.aborter = null;
    if (session.audio) {
      session.audio.onended = null;
      session.audio.onerror = null;
      try {
        session.audio.pause();
      } catch {}
      if (session.audio.src) win.URL?.revokeObjectURL?.(session.audio.src);
      session.audio = null;
    }
  }

  function finish(session, detail) {
    if (current !== session) return;
    releaseAudio(session);
    current = null;
    status = "idle";
    session.notify?.("idle", detail);
  }

  function stop() {
    if (!supported) return;
    run++;
    synth.cancel();
    const session = current;
    if (session) releaseAudio(session);
    current = null;
    status = "idle";
    session?.notify?.("idle");
  }

  function open(id, onChange, hint = null) {
    if (!supported) {
      onChange?.("idle", "Reading aloud is not supported in this browser.");
      return null;
    }
    stop();
    const session = {
      id,
      notify: onChange,
      queue: [],
      busy: false,
      ended: false,
      mine: ++run,
      hint,
      last: null,
      missing: [],
      audio: null,
      aborter: null,
      cloudFailed: false,
    };
    current = session;

    const alive = () => current === session && session.mine === run;

    const markPlaying = () => {
      if (status !== "playing" && status !== "paused") {
        status = "playing";
        session.notify?.("playing");
      }
    };

    const speakOnDevice = (item, code) => {
      const locale = speechLocale(code, win.navigator?.language);
      const voices = synth.getVoices();
      const voice = locale && voices.length ? pickVoice(voices, locale) : null;
      if (!locale || (voices.length && !voice)) {
        session.missing.push(code);
        session.busy = false;
        pump();
        return;
      }
      const utterance = new Utterance(item.text);
      if (voice) utterance.voice = voice;
      utterance.lang = voice ? voice.lang : locale;
      utterance.rate = 1;
      utterance.onend = () => {
        session.busy = false;
        pump();
      };
      utterance.onerror = (event) => {
        if (!alive()) return;
        if (event.error === "interrupted" || event.error === "canceled") return;
        run++;
        finish(session, "Reading aloud failed. Try again.");
      };
      markPlaying();
      synth.speak(utterance);
    };

    const fetchCloud = (item) => {
      if (!item.audio) {
        session.aborter = session.aborter || new AbortController();
        item.audio = cloud.fetchAudio(item.text, session.aborter.signal);
        item.audio.catch(() => {});
      }
      return item.audio;
    };

    const prefetchNext = () => {
      const next = session.queue.find((q) => q.cloud);
      if (next && !session.cloudFailed) fetchCloud(next);
    };

    const speakFromCloud = async (item, code) => {
      let blob;
      try {
        blob = await fetchCloud(item);
        if (!alive()) return;
        const audio = new win.Audio(win.URL.createObjectURL(blob));
        session.audio = audio;
        audio.onended = () => {
          if (!alive()) return;
          win.URL.revokeObjectURL(audio.src);
          session.audio = null;
          session.busy = false;
          pump();
        };
        audio.onerror = () => {
          if (!alive()) return;
          fallback();
        };
        markPlaying();
        prefetchNext();
        await audio.play();
      } catch {
        if (!alive()) return;
        fallback();
      }
      function fallback() {
        if (session.audio) {
          session.audio.onended = null;
          session.audio.onerror = null;
          session.audio = null;
        }
        if (!session.cloudFailed) {
          session.cloudFailed = true;
          session.notify?.(status === "idle" ? "playing" : status, "The natural voice is unavailable, so your device voice is being used.");
        }
        speakOnDevice(item, code);
      }
    };

    const pump = () => {
      if (!alive() || session.busy) return;
      const item = session.queue.shift();
      if (item === undefined) {
        if (session.ended) finish(session, session.missing.length ? describeMissing(session.missing) : undefined);
        return;
      }
      const code = item.code || session.last || "en";
      session.last = code;
      session.busy = true;
      if (item.cloud && !session.cloudFailed) speakFromCloud(item, code);
      else speakOnDevice(item, code);
    };

    return {
      feed(markdown) {
        if (current !== session) return false;
        const useCloud = cloudOn();
        const chunks = chunkForSpeech(speakable(markdown), 200, (t) => detectLanguage(t, session.hint).code);
        if (!chunks.length) return false;
        const items = [];
        for (const text of chunks) {
          const code = detectLanguage(text, session.hint).code;
          const wantsCloud = useCloud && cloudCode(code);
          const last = items[items.length - 1];
          if (wantsCloud && last && last.cloud && last.code === code && last.text.length + text.length + 1 <= CLOUD_CHUNK) last.text += ` ${text}`;
          else items.push({ text, code, cloud: wantsCloud });
        }
        session.queue.push(...items);
        pump();
        return true;
      },
      end() {
        if (current !== session) return;
        session.ended = true;
        pump();
      },
      get open() {
        return current === session;
      },
    };
  }

  function play(id, markdown, onChange, hint = null) {
    if (!supported) {
      onChange?.("idle", "Reading aloud is not supported in this browser.");
      return false;
    }
    if (!chunkForSpeech(speakable(markdown)).length) {
      stop();
      onChange?.("idle", "There is nothing to read aloud in this reply.");
      return false;
    }
    const feeder = open(id, onChange, hint);
    feeder.feed(markdown);
    feeder.end();
    return true;
  }

  function pause() {
    if (!supported || status !== "playing") return;
    if (current?.audio) current.audio.pause();
    else synth.pause();
    status = "paused";
    current?.notify?.("paused");
  }

  function resume() {
    if (!supported || status !== "paused") return;
    if (current?.audio) current.audio.play().catch(() => {});
    else synth.resume();
    status = "playing";
    current?.notify?.("playing");
  }

  return {
    supported,
    play,
    open,
    pause,
    resume,
    stop,
    get status() {
      return status;
    },
    get owner() {
      return current ? current.id : null;
    },
  };
}
