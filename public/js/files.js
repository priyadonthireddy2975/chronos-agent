const textExtensions = new Set(["txt", "md", "markdown", "csv", "tsv", "json", "log", "html", "htm", "xml", "yaml", "yml", "toml", "ini", "js", "mjs", "ts", "tsx", "jsx", "py", "java", "c", "h", "cpp", "go", "rs", "rb", "php", "sh", "sql", "css", "tex", "rtf"]);

export const acceptTypes = [".pdf", ...[...textExtensions].map((e) => "." + e)].join(",");
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

export function extensionOf(name) {
  const dot = String(name).lastIndexOf(".");
  return dot === -1 ? "" : String(name).slice(dot + 1).toLowerCase();
}

export function kindOf(file) {
  const ext = extensionOf(file.name);
  if (ext === "pdf" || file.type === "application/pdf") return "pdf";
  if (textExtensions.has(ext) || (file.type || "").startsWith("text/")) return "text";
  return "unsupported";
}

export function labelled(name, text) {
  return `[File: ${name}]\n${text.trim()}`;
}

export function fileLabel(text) {
  const match = /^\[File: ([^\]\n]{1,200})\]\n/.exec(text);
  return match ? match[1] : null;
}

export async function readFile(file, { fetchImpl = fetch, pdfBytes = 15 * 1024 * 1024 } = {}) {
  const kind = kindOf(file);
  if (kind === "unsupported") return { ok: false, message: `${file.name}: only PDF and text files can be added. Word files can be saved as PDF first.` };
  if (kind === "text") {
    if (file.size > MAX_TEXT_FILE_BYTES) return { ok: false, message: `${file.name} is larger than 2 MB.` };
    const text = (await file.text()).replace(/\u0000/g, "");
    if (!text.trim()) return { ok: false, message: `${file.name} is empty.` };
    return { ok: true, text: labelled(file.name, text) };
  }
  if (file.size > pdfBytes) return { ok: false, message: `${file.name} is larger than ${Math.round(pdfBytes / 1048576)} MB.` };
  try {
    const response = await fetchImpl("/api/extract", { method: "POST", headers: { "Content-Type": "application/pdf" }, body: file });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, message: `${file.name}: ${data.error || "could not be read."}` };
    return { ok: true, text: labelled(file.name, data.text) };
  } catch {
    return { ok: false, message: `${file.name}: could not reach the server.` };
  }
}
