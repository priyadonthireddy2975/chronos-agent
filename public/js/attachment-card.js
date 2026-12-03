import { describe } from "./attachments.js";
import { fileLabel } from "./files.js";
import { icon, iconButton } from "./icons.js";

let counter = 0;

export function createAttachmentCard({ text, onRemove }) {
  const name = fileLabel(text);
  const info = describe(name ? text.slice(text.indexOf("\n") + 1) : text);
  const id = `att-${++counter}`;
  const card = document.createElement("div");
  card.className = "att";

  const head = document.createElement("div");
  head.className = "att-head";

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "att-toggle";
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", id);
  toggle.title = "Show or hide the full pasted text";

  const badge = document.createElement("span");
  badge.className = "att-badge";
  badge.append(icon("file", 18));

  const body = document.createElement("span");
  body.className = "att-text";
  const title = document.createElement("span");
  title.className = "att-title";
  title.textContent = name || info.preview || "Pasted text";
  const meta = document.createElement("span");
  meta.className = "att-meta";
  meta.textContent = `${name ? "File" : "Pasted text"} · ${info.meta}`;
  body.append(title, meta);

  const chevron = icon("chevron", 16);
  chevron.classList.add("att-chevron");
  toggle.append(badge, body, chevron);
  head.append(toggle);

  if (onRemove) {
    const remove = iconButton("close", "Remove pasted text", () => onRemove(card), "att-remove");
    head.append(remove);
  }

  const full = document.createElement("pre");
  full.className = "att-full";
  full.id = id;
  full.hidden = true;
  full.tabIndex = 0;
  full.textContent = text;

  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(open));
    card.classList.toggle("open", open);
    full.hidden = !open;
  });

  card.append(head, full);
  return card;
}
