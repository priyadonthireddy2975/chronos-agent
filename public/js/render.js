export function safeUrl(url) {
  try {
    const parsed = new URL(String(url));
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : "#";
  } catch {
    return "#";
  }
}

export function inline(parent, text, urls) {
  text.split(/(\*\*[^*]+\*\*|\[\d+(?:\s*,\s*\d+)*\])/g).forEach((part) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      const strong = document.createElement("strong");
      strong.textContent = part.slice(2, -2);
      parent.appendChild(strong);
    } else if (/^\[\d+(?:\s*,\s*\d+)*\]$/.test(part)) {
      parent.appendChild(document.createTextNode("["));
      part.slice(1, -1).split(",").forEach((raw, i) => {
        const id = Number(raw.trim());
        if (i) parent.appendChild(document.createTextNode(", "));
        const url = urls.get(id);
        if (url) {
          const a = document.createElement("a");
          a.className = "cite";
          a.href = safeUrl(url);
          a.target = "_blank";
          a.rel = "noopener";
          a.textContent = String(id);
          parent.appendChild(a);
        } else {
          parent.appendChild(document.createTextNode(String(id)));
        }
      });
      parent.appendChild(document.createTextNode("]"));
    } else if (part) {
      parent.appendChild(document.createTextNode(part));
    }
  });
}

export function renumber(text, sources) {
  const used = [];
  text.replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (m, ids) => {
    ids.split(",").forEach((x) => {
      const n = Number(x.trim());
      if (!used.includes(n)) used.push(n);
    });
    return m;
  });
  const known = new Map((sources || []).map((src) => [src.id, src]));
  const order = used.filter((n) => known.has(n));
  const map = new Map(order.map((n, i) => [n, i + 1]));
  const out = text.replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (m, ids) => {
    const mapped = ids.split(",").map((x) => map.get(Number(x.trim()))).filter(Boolean);
    return mapped.length ? "[" + mapped.join(", ") + "]" : "";
  });
  return { text: out, sources: order.map((n) => ({ ...known.get(n), id: map.get(n) })) };
}

function addSources(bubble, sources) {
  if (!sources || !sources.length) return;
  const box = document.createElement("details");
  box.className = "sources";
  const summary = document.createElement("summary");
  summary.textContent = "Sources (" + sources.length + ")";
  box.appendChild(summary);
  sources.forEach((source) => {
    const line = document.createElement("div");
    const link = document.createElement("a");
    link.href = safeUrl(source.url);
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = source.title;
    line.append("[" + source.id + "] ", link, source.publishedDate ? " (" + source.publishedDate + ")" : "");
    box.appendChild(line);
  });
  bubble.appendChild(box);
}

export function renderAnswer(bubble, rawText, rawSources) {
  const { text, sources } = renumber(rawText, rawSources);
  const urls = new Map(sources.map((src) => [src.id, src.url]));
  bubble.textContent = "";
  bubble.classList.add("rendered");
  let items = null;
  text.split("\n").forEach((line) => {
    const item = line.match(/^\s*[*-]\s+(.*)$/);
    if (item) {
      if (!items) {
        items = document.createElement("ul");
        bubble.appendChild(items);
      }
      const li = document.createElement("li");
      inline(li, item[1], urls);
      items.appendChild(li);
    } else {
      items = null;
      if (line.trim()) {
        const p = document.createElement("p");
        inline(p, line, urls);
        bubble.appendChild(p);
      }
    }
  });
  addSources(bubble, sources);
  return text;
}
