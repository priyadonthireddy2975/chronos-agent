import { appendTranscript, checkAdd, shouldAttach } from "./attachments.js";
import { createAttachmentCard } from "./attachment-card.js";
import { createDictation } from "./dictation.js";
import { acceptTypes, readFile } from "./files.js";
import { label, setIcon } from "./icons.js";
import { AUTO, LANGUAGES, languageByCode, micLocale, normalizeSetting } from "./languages.js";

export function createComposer({ form, onSubmit, limits, store = { get: () => null, set: () => {} } }) {
  const input = form.querySelector("#input");
  const tray = form.querySelector("#attachments");
  const micButton = form.querySelector("#mic");
  const langSelect = form.querySelector("#lang");
  const discardButton = form.querySelector("#discard");
  const attachButton = form.querySelector("#attach");
  const fileInput = form.querySelector("#files");
  const sendButton = form.querySelector("#send");
  const listening = form.querySelector("#listening");
  const notice = form.querySelector("#notice");

  const attachments = [];
  let busy = false;
  let base = "";
  let origin = "";
  let noticeTimer = 0;

  setIcon(sendButton, "send");
  label(sendButton, "Send message (Enter)");

  function say(text, sticky = false) {
    clearTimeout(noticeTimer);
    notice.textContent = text;
    notice.classList.toggle("show", Boolean(text));
    if (text && !sticky) noticeTimer = setTimeout(() => say(""), 9000);
  }

  function grow() {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 240)}px`;
  }

  function refresh() {
    const has = Boolean(input.value.trim()) || attachments.length > 0;
    sendButton.disabled = busy || !has;
    tray.hidden = attachments.length === 0;
  }

  function addAttachment(text) {
    const entry = { text };
    const card = createAttachmentCard({
      text,
      onRemove: () => {
        attachments.splice(attachments.indexOf(entry), 1);
        card.remove();
        refresh();
        input.focus();
      },
    });
    entry.card = card;
    attachments.push(entry);
    tray.append(card);
    refresh();
  }

  let setting = normalizeSetting(store.get("chronos.lang"));
  const auto = document.createElement("option");
  auto.value = AUTO;
  auto.textContent = "Auto";
  langSelect.append(auto, ...LANGUAGES.map((l) => Object.assign(document.createElement("option"), { value: l.code, textContent: l.native, title: l.name })));
  langSelect.value = setting;
  langSelect.title = "Language. Auto: the microphone uses your browser's language and replies follow the language you write in.";

  const dictation = createDictation({
    getLang: () => micLocale(setting, window.navigator?.language),
    onText: (transcript) => {
      input.value = appendTranscript(base, transcript);
      grow();
      refresh();
    },
    onState: (state) => {
      const on = state !== "idle";
      micButton.classList.toggle("recording", on);
      micButton.setAttribute("aria-pressed", String(on));
      listening.hidden = state !== "listening";
      discardButton.hidden = !on;
      setIcon(micButton, on ? "stop" : "mic");
      label(micButton, on ? "Stop dictation (Esc)" : "Dictate (Alt+Shift+M)");
      if (!on) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        refresh();
      }
    },
    onError: (message) => say(message),
  });

  langSelect.addEventListener("change", () => {
    setting = normalizeSetting(langSelect.value);
    store.set("chronos.lang", setting);
    const chosen = languageByCode(setting);
    if (dictation.active) {
      dictation.stop();
      say(`Language set to ${chosen ? chosen.name : "Auto"}. Tap the microphone to keep dictating.`);
    } else if (chosen) {
      say(`Voice input and replies now use ${chosen.name}.`);
    } else {
      say("Auto: the microphone uses your browser's language; replies follow the language you write in.");
    }
  });

  setIcon(attachButton, "attach");
  label(attachButton, "Add PDF or text files");
  fileInput.accept = acceptTypes;
  attachButton.addEventListener("click", () => fileInput.click());

  async function addFiles(files) {
    const messages = [];
    for (const file of files) {
      const result = await readFile(file, { pdfBytes: limits().pdfBytes });
      if (!result.ok) {
        messages.push(result.message);
        continue;
      }
      const problem = checkAdd(
        attachments.map((a) => a.text),
        result.text,
        limits(),
      );
      if (problem) messages.push(`${file.name}: ${problem}`);
      else addAttachment(result.text);
    }
    say(messages.join(" "), messages.length > 0);
  }

  fileInput.addEventListener("change", async () => {
    const files = [...fileInput.files];
    fileInput.value = "";
    if (!files.length) return;
    say("Reading file…", true);
    await addFiles(files);
  });

  form.addEventListener("dragover", (event) => {
    if ([...(event.dataTransfer?.types || [])].includes("Files")) event.preventDefault();
  });
  form.addEventListener("drop", async (event) => {
    const files = [...(event.dataTransfer?.files || [])];
    if (!files.length) return;
    event.preventDefault();
    say("Reading file…", true);
    await addFiles(files);
  });

  setIcon(discardButton, "close");
  label(discardButton, "Discard dictation");
  discardButton.addEventListener("click", () => {
    dictation.abort();
    input.value = origin;
    grow();
    refresh();
    say("Dictation discarded.");
    input.focus();
  });

  setIcon(micButton, "mic");
  if (dictation.supported) {
    label(micButton, "Dictate (Alt+Shift+M)");
  } else {
    micButton.disabled = true;
    label(micButton, dictation.reason);
  }

  function toggleMic() {
    if (!dictation.supported) {
      say(dictation.reason);
      return;
    }
    if (dictation.active) {
      dictation.stop();
      return;
    }
    say("");
    base = input.value;
    origin = input.value;
    dictation.start();
  }

  micButton.addEventListener("click", toggleMic);

  input.addEventListener("input", () => {
    if (dictation.active) {
      base = input.value;
      dictation.rebase();
    }
    grow();
    refresh();
  });

  input.addEventListener("paste", (event) => {
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!shouldAttach(text)) return;
    event.preventDefault();
    const problem = checkAdd(
      attachments.map((a) => a.text),
      text,
      limits(),
    );
    if (problem) {
      say(problem);
      return;
    }
    addAttachment(text);
    say("");
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.altKey && event.shiftKey && event.code === "KeyM") {
      event.preventDefault();
      toggleMic();
    } else if (event.key === "Escape" && dictation.active) {
      event.preventDefault();
      dictation.stop();
    }
  });

  window.addEventListener("pagehide", () => dictation.abort());

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy) return;
    if (dictation.active) dictation.abort();
    const message = input.value.trim();
    if (!message && !attachments.length) return;
    const max = limits().messageChars;
    if (message.length > max) {
      say(`Typed text is limited to ${max.toLocaleString("en-US")} characters. Paste long text instead and it will be attached in full.`);
      return;
    }
    const payload = { message, attachments: attachments.map((a) => a.text) };
    input.value = "";
    attachments.splice(0).forEach((a) => a.card.remove());
    say("");
    grow();
    refresh();
    onSubmit(payload);
  });

  refresh();

  return {
    input,
    focus: () => input.focus(),
    say,
    setBusy(value) {
      busy = value;
      refresh();
    },
    load(message, texts) {
      if (input.value.trim() || attachments.length) {
        say("Send or clear your current draft first.");
        return false;
      }
      input.value = message;
      texts.forEach(addAttachment);
      grow();
      refresh();
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      return true;
    },
    stopDictation: () => dictation.abort(),
    destroy: () => dictation.abort(),
    dictation,
    language: () => setting,
    hint: () => (setting === AUTO ? null : setting),
  };
}
