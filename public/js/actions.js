import { iconButton, label, setIcon } from "./icons.js";

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    area.remove();
    return ok;
  }
}

let ids = 0;

export function createActions({ text, speaker, hint, onRegenerate, onNotice }) {
  const id = `reply-${++ids}`;
  const bar = document.createElement("div");
  bar.className = "actions";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Reply actions");

  const copy = iconButton("copy", "Copy reply", async () => {
    const ok = await copyText(text);
    setIcon(copy, ok ? "check" : "copy");
    label(copy, ok ? "Copied" : "Copy failed");
    setTimeout(() => {
      setIcon(copy, "copy");
      label(copy, "Copy reply");
    }, 1500);
  });

  const talk = iconButton("speaker", "Read aloud", null, "talk");
  const stop = iconButton("stop", "Stop reading", null, "stop");
  stop.hidden = true;
  const regen = iconButton("refresh", "Regenerate (asks again)", onRegenerate, "regen");

  function show(state, detail) {
    stop.hidden = state === "idle";
    talk.classList.toggle("active", state !== "idle");
    if (state === "playing") {
      setIcon(talk, "pause");
      label(talk, "Pause reading");
    } else if (state === "paused") {
      setIcon(talk, "play");
      label(talk, "Resume reading");
    } else {
      setIcon(talk, "speaker");
      label(talk, "Read aloud");
    }
    if (detail) onNotice?.(detail);
  }

  talk.addEventListener("click", () => {
    if (speaker.owner === id && speaker.status === "playing") speaker.pause();
    else if (speaker.owner === id && speaker.status === "paused") speaker.resume();
    else speaker.play(id, text, show, hint?.() ?? null);
  });
  stop.addEventListener("click", () => speaker.stop());

  if (!speaker.supported) {
    talk.disabled = true;
    label(talk, "Reading aloud is not supported in this browser");
  }

  bar.append(copy, talk, stop, regen);
  return bar;
}
