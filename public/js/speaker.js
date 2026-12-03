import { chunkForSpeech, pickVoice, speakable } from "./speakable.js";

export function createSpeaker(win = window) {
  const synth = win.speechSynthesis;
  const Utterance = win.SpeechSynthesisUtterance;
  const supported = Boolean(synth && Utterance);
  let current = null;
  let status = "idle";
  let run = 0;

  function finish(session, detail) {
    if (current !== session) return;
    current = null;
    status = "idle";
    session.notify?.("idle", detail);
  }

  function stop() {
    if (!supported) return;
    run++;
    synth.cancel();
    const session = current;
    current = null;
    status = "idle";
    session?.notify?.("idle");
  }

  function open(id, onChange) {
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
      voice: pickVoice(synth.getVoices(), win.navigator?.language),
    };
    current = session;

    const pump = () => {
      if (current !== session || session.mine !== run || session.busy) return;
      const text = session.queue.shift();
      if (text === undefined) {
        if (session.ended) finish(session);
        return;
      }
      session.busy = true;
      const utterance = new Utterance(text);
      if (session.voice) {
        utterance.voice = session.voice;
        utterance.lang = session.voice.lang;
      } else {
        utterance.lang = win.navigator?.language || "en-US";
      }
      utterance.rate = 1;
      utterance.onend = () => {
        session.busy = false;
        pump();
      };
      utterance.onerror = (event) => {
        if (current !== session || session.mine !== run) return;
        if (event.error === "interrupted" || event.error === "canceled") return;
        run++;
        finish(session, "Reading aloud failed. Try again.");
      };
      if (status !== "playing" && status !== "paused") {
        status = "playing";
        session.notify?.("playing");
      }
      synth.speak(utterance);
    };

    return {
      feed(markdown) {
        if (current !== session) return false;
        const chunks = chunkForSpeech(speakable(markdown));
        if (!chunks.length) return false;
        session.queue.push(...chunks);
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

  function play(id, markdown, onChange) {
    if (!supported) {
      onChange?.("idle", "Reading aloud is not supported in this browser.");
      return false;
    }
    if (!chunkForSpeech(speakable(markdown)).length) {
      stop();
      onChange?.("idle", "There is nothing to read aloud in this reply.");
      return false;
    }
    const feeder = open(id, onChange);
    feeder.feed(markdown);
    feeder.end();
    return true;
  }

  function pause() {
    if (!supported || status !== "playing") return;
    synth.pause();
    status = "paused";
    current?.notify?.("paused");
  }

  function resume() {
    if (!supported || status !== "paused") return;
    synth.resume();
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
