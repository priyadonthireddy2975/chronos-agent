import { attachmentLimits, checkAttachments, composeMessage, splitMessage } from "../../src/attachments.js";
import { appendTranscript, checkAdd, describe, joinPieces, shouldAttach } from "../../public/js/attachments.js";
import { createDictation, dictationSupport } from "../../public/js/dictation.js";
import { createSpeaker } from "../../public/js/speaker.js";
import { chunkForSpeech, pickVoice, speakable } from "../../public/js/speakable.js";
import type { Register } from "./util.js";

const makeDictation = (options: any) => createDictation(options);

class FakeRecognition {
  static last: FakeRecognition | null = null;
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  onstart: (() => void) | null = null;
  onresult: ((e: any) => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stopped = false;
  aborted = false;
  constructor() {
    FakeRecognition.last = this;
  }
  start() {
    this.started = true;
    this.onstart?.();
  }
  stop() {
    this.stopped = true;
    this.onend?.();
  }
  abort() {
    this.aborted = true;
  }
  say(items: Array<[string, boolean]>) {
    const results = items.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal }));
    this.onresult?.({ results });
  }
}

function fakeWin(extra: object = {}) {
  return { SpeechRecognition: FakeRecognition, isSecureContext: true, navigator: { language: "en-GB" }, ...extra } as any;
}

class FakeUtterance {
  voice: unknown = null;
  lang = "";
  rate = 1;
  onend: (() => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  constructor(public text: string) {}
}

function fakeSynth() {
  const spoken: FakeUtterance[] = [];
  const synth = {
    spoken,
    cancelled: 0,
    paused: false,
    voices: [] as unknown[],
    speak(u: FakeUtterance) {
      spoken.push(u);
    },
    cancel() {
      synth.cancelled++;
    },
    pause() {
      synth.paused = true;
    },
    resume() {
      synth.paused = false;
    },
    getVoices() {
      return synth.voices;
    },
  };
  const win = { speechSynthesis: synth, SpeechSynthesisUtterance: FakeUtterance, navigator: { language: "en-US" } } as any;
  return { synth, win };
}

export default function register(test: Register) {
  test("attachments: a composed message splits back into the same instruction and the exact pasted text", () => {
    const texts = ["line one\nline two\n", "second  text\twith tabs"];
    const out = splitMessage(composeMessage("Summarise these", texts));
    return out.message === "Summarise these" && out.attachments.length === 2 && out.attachments[0] === texts[0] && out.attachments[1] === texts[1];
  });
  test("attachments: pasted text that contains the closing tag or a fake header is kept whole", () => {
    const tricky = 'before\n</attachment>\n<attachment index="9" chars="3">\nabc\n</attachment>\nafter';
    const out = splitMessage(composeMessage("check", [tricky]));
    return out.attachments.length === 1 && out.attachments[0] === tricky && out.message === "check";
  });
  test("attachments: unicode, CRLF and a very large paste survive unchanged", () => {
    const big = "café \u{1F600} 中文\r\nrow\r\n".repeat(4000);
    const out = splitMessage(composeMessage("go", [big]));
    return out.attachments[0] === big && big.length > 50_000;
  });
  test("attachments: plain messages and an attachment with no instruction are handled", () => {
    const plain = splitMessage("hello there");
    const only = splitMessage(composeMessage("", ["just text"]));
    return plain.message === "hello there" && plain.attachments.length === 0 && only.message === "" && only.attachments[0] === "just text";
  });
  test("attachments: a user typing a lookalike header with a wrong length is not mistaken for an attachment", () => {
    const fake = 'my note\n<attachment index="1" chars="999">\nshort\n</attachment>';
    const out = splitMessage(fake);
    return out.message === fake && out.attachments.length === 0;
  });
  test("attachments: the server refuses oversized or too many attachments instead of truncating", () => {
    const tooBig = checkAttachments(["x".repeat(attachmentLimits.maxChars + 1)]);
    const tooMany = checkAttachments(Array.from({ length: attachmentLimits.maxCount + 1 }, () => "x"));
    return Boolean(tooBig) && /limit/.test(tooBig!) && Boolean(tooMany) && checkAttachments(["fine"]) === null;
  });
  test("paste: short text stays in the box and long or many-line text becomes an attachment", () => {
    return !shouldAttach("a quick question") && !shouldAttach("") && !shouldAttach("   ") && shouldAttach("x".repeat(800)) && shouldAttach("a\n".repeat(10)) && !shouldAttach("a\n".repeat(5));
  });
  test("paste: the card shows the first line, the character count and the line count", () => {
    const d = describe("\n  Quarterly report  \nsecond line\nthird");
    return d.preview === "Quarterly report" && d.chars === 39 && d.lines === 4 && /39 characters/.test(d.meta) && /4 lines/.test(d.meta);
  });
  test("paste: limits are reported before anything is cut", () => {
    const limits = { attachmentChars: 100, attachmentCount: 2, messageChars: 4000 };
    return checkAdd(["a", "b"], "c", limits) !== null && /100/.test(checkAdd(["a"], "x".repeat(200), limits) ?? "") && checkAdd(["a"], "b", limits) === null;
  });
  test("dictation: the transcript is appended to what was already typed", () => {
    return appendTranscript("Please summarise", "this text") === "Please summarise this text" && appendTranscript("", " hello ") === "hello" && appendTranscript("line\n", "next") === "line\nnext" && appendTranscript("keep", "  ") === "keep";
  });
  test("dictation: result pieces are joined with single spaces", () => {
    return joinPieces(["hello", " world", "again"]) === "hello world again" && joinPieces(["", "  "]) === "";
  });
  test("dictation: unsupported browsers and insecure pages are reported, not thrown", () => {
    const none = dictationSupport({ isSecureContext: true } as any);
    const insecure = dictationSupport({ SpeechRecognition: FakeRecognition, isSecureContext: false } as any);
    const d = makeDictation({ win: { isSecureContext: true } as any });
    return !none.ok && /not supported/.test(none.reason ?? "") && !insecure.ok && /secure/.test(insecure.reason ?? "") && !d.supported && d.start() === false;
  });
  test("dictation: live and final text arrive together and the session ends cleanly", () => {
    const texts: string[] = [];
    const states: string[] = [];
    const d = makeDictation({ win: fakeWin(), onText: (t: string) => texts.push(t), onState: (s: string) => states.push(s) });
    d.start();
    const r = FakeRecognition.last!;
    r.say([["hello", true], [" wor", false]]);
    r.say([["hello", true], [" world", true]]);
    d.stop();
    return r.continuous && r.interimResults && r.lang === "en-GB" && texts[0] === "hello wor" && texts[1] === "hello world" && r.stopped && states.join(",") === "starting,listening,idle" && !d.active;
  });
  test("dictation: editing during recording rebases so earlier speech is not typed twice", () => {
    const texts: string[] = [];
    const d = makeDictation({ win: fakeWin(), onText: (t: string) => texts.push(t) });
    d.start();
    const r = FakeRecognition.last!;
    r.say([["first part", true]]);
    d.rebase();
    r.say([["first part", true], ["second part", false]]);
    return texts[1] === "second part";
  });
  test("dictation: permission, microphone and network errors give plain messages; silence is not an error", () => {
    const seen: string[] = [];
    const d = makeDictation({ win: fakeWin(), onError: (m: string) => seen.push(m) });
    d.start();
    const r = FakeRecognition.last!;
    for (const code of ["not-allowed", "audio-capture", "network", "no-speech", "aborted", "weird"]) r.onerror?.({ error: code });
    return seen.length === 4 && /blocked/.test(seen[0]) && /microphone/i.test(seen[1]) && /internet/.test(seen[2]) && /weird/.test(seen[3]);
  });
  test("dictation: keeps listening through pauses until the person stops it", () => {
    const texts: string[] = [];
    const states: string[] = [];
    const d = makeDictation({ win: fakeWin(), onText: (t: string) => texts.push(t), onState: (s: string) => states.push(s) });
    d.start();
    const first = FakeRecognition.last!;
    first.say([["hello there", true]]);
    first.onerror?.({ error: "no-speech" });
    first.onend?.();
    const second = FakeRecognition.last!;
    second.say([["how are you", false]]);
    second.say([["how are you", true]]);
    const still = d.active && second !== first && !second.stopped;
    d.stop();
    return still && texts.join("|") === "hello there|hello there how are you|hello there how are you" && states[states.length - 1] === "idle" && states.filter((x) => x === "idle").length === 1 && !d.active;
  });
  test("dictation: a fatal error or an explicit stop ends the session without restarting", () => {
    const d = makeDictation({ win: fakeWin(), onError: () => {} });
    d.start();
    const a = FakeRecognition.last!;
    a.onerror?.({ error: "not-allowed" });
    a.onend?.();
    const afterError = FakeRecognition.last === a && !d.active;
    d.start();
    const b = FakeRecognition.last!;
    d.stop();
    return afterError && FakeRecognition.last === b && b.stopped && !d.active;
  });
  test("dictation: gives up after repeated empty restarts instead of looping forever", () => {
    const d = makeDictation({ win: fakeWin() });
    d.start();
    let count = 0;
    while (d.active && count < 50) {
      FakeRecognition.last!.onend?.();
      count++;
    }
    return !d.active && count <= 7;
  });
  test("dictation: abort releases the recogniser, drops handlers and returns to idle", () => {
    const d = makeDictation({ win: fakeWin() });
    d.start();
    const r = FakeRecognition.last!;
    d.abort();
    return r.aborted && r.onresult === null && r.onend === null && !d.active && d.start() === true;
  });
  test("dictation: starting twice does not open a second session", () => {
    const d = makeDictation({ win: fakeWin() });
    d.start();
    const first = FakeRecognition.last;
    d.start();
    return FakeRecognition.last === first;
  });
  test("speech text: markdown, citation markers and URLs are not read aloud", () => {
    const out = speakable("## Pricing\n\n**Neon** costs $19 per month [1, 2].\n- Render: $7 [3]\n- See [the docs](https://neon.com/docs) or https://render.com/pricing (https://x.test/a)\n\n`code` and ```\nblock\n```");
    return !/[#*`\[\]]/.test(out) && !/https?:|www\./.test(out) && /Neon costs \$19 per month\./.test(out) && /Render: \$7\./.test(out) && /the docs/.test(out) && !/block/.test(out) && !/ \./.test(out);
  });
  test("speech text: empty or symbol-only replies produce nothing to read", () => {
    return speakable("") === "" && speakable("   \n  ") === "" && speakable("[1]") === "" && speakable("---") === "";
  });
  test("speech text: long replies are cut at sentence boundaries into short chunks", () => {
    const text = Array.from({ length: 40 }, (_, i) => `This is sentence number ${i} with a few words.`).join(" ");
    const chunks = chunkForSpeech(text, 200);
    return chunks.length > 5 && chunks.every((c: string) => c.length <= 200) && chunks.join(" ").replace(/\s+/g, " ") === text;
  });
  test("speech text: one very long sentence is still split", () => {
    const chunks = chunkForSpeech(`${"word ".repeat(200)}end.`, 200);
    return chunks.length >= 5 && chunks.every((c: string) => c.length <= 201);
  });
  test("voice choice: prefers a natural voice in the user's language and avoids novelty voices", () => {
    const voices = [
      { name: "Zarvox", lang: "en-US", default: true },
      { name: "Alex", lang: "en-US" },
      { name: "Microsoft Aria Online (Natural)", lang: "en-US" },
      { name: "Thomas", lang: "fr-FR" },
    ];
    return pickVoice(voices, "en-US")?.name === "Microsoft Aria Online (Natural)" && pickVoice(voices, "fr-CA")?.name === "Thomas" && pickVoice([], "en-US") === null && pickVoice([{ name: "Thomas", lang: "fr-FR" }], "ja-JP") === null;
  });
  test("speaker: replies are read chunk by chunk and finish idle", () => {
    const { synth, win } = fakeSynth();
    const sp = createSpeaker(win);
    const states: string[] = [];
    sp.play("a", "First sentence. Second sentence.", (s: string) => states.push(s));
    const spoken = synth.spoken.length;
    synth.spoken[0].onend?.();
    return sp.supported && spoken === 1 && states[0] === "playing" && states[states.length - 1] === "idle" && sp.status === "idle" && synth.spoken[0].text.length > 0;
  });
  test("speaker: pause, resume and stop change state and stop clears the queue", () => {
    const { synth, win } = fakeSynth();
    const sp = createSpeaker(win);
    const states: string[] = [];
    sp.play("a", "x ".repeat(300) + ".", (s: string) => states.push(s));
    sp.pause();
    const paused = synth.paused && sp.status === "paused";
    sp.resume();
    const resumed = !synth.paused && sp.status === "playing";
    const queued = synth.spoken.length;
    sp.stop();
    synth.spoken[0].onend?.();
    return paused && resumed && String(sp.status) === "idle" && states.includes("paused") && states[states.length - 1] === "idle" && synth.spoken.length === queued;
  });
  test("speaker: starting a second reply stops the first so two never play together", () => {
    const { synth, win } = fakeSynth();
    const sp = createSpeaker(win);
    const first: string[] = [];
    const second: string[] = [];
    sp.play("a", "Hello there.", (s: string) => first.push(s));
    sp.play("b", "Another reply.", (s: string) => second.push(s));
    return first[first.length - 1] === "idle" && sp.owner === "b" && second[0] === "playing" && synth.cancelled >= 2;
  });
  test("speaker: an old reply's late events cannot restart playback after stop", () => {
    const { synth, win } = fakeSynth();
    const sp = createSpeaker(win);
    sp.play("a", "One. Two. Three.".repeat(30), () => {});
    const old = synth.spoken[0];
    sp.stop();
    const before = synth.spoken.length;
    old.onend?.();
    return synth.spoken.length === before && String(sp.status) === "idle";
  });
  test("speaker: a real playback error is reported and resets, an interruption is ignored", () => {
    const { synth, win } = fakeSynth();
    const sp = createSpeaker(win);
    const events: Array<[string, string | undefined]> = [];
    sp.play("a", "One. Two.", (s: string, d?: string) => events.push([s, d]));
    synth.spoken[0].onerror?.({ error: "interrupted" });
    const still = sp.status === "playing";
    synth.spoken[0].onerror?.({ error: "synthesis-failed" });
    return still && String(sp.status) === "idle" && events[events.length - 1][0] === "idle" && /failed/.test(events[events.length - 1][1] ?? "");
  });
  test("speaker: unsupported browsers and empty replies fail politely", () => {
    const none = createSpeaker({} as any);
    const { win } = fakeSynth();
    const sp = createSpeaker(win);
    let detail = "";
    const ok = sp.play("a", "[1] https://x.test", (_s: string, d?: string) => (detail = d ?? ""));
    return !none.supported && none.play("a", "hi") === false && ok === false && /nothing to read/.test(detail);
  });
}
