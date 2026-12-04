const textExtensions = new Set(["txt", "md", "markdown", "csv", "tsv", "json", "log", "html", "htm", "xml", "yaml", "yml", "toml", "ini", "js", "mjs", "ts", "tsx", "jsx", "py", "java", "c", "h", "cpp", "go", "rs", "rb", "php", "sh", "sql", "css", "tex", "rtf"]);

const imageTypes = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", heic: "image/heic", heif: "image/heif" };

export const acceptTypes = [".pdf", ...Object.keys(imageTypes).map((e) => "." + e), ...[...textExtensions].map((e) => "." + e)].join(",");
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

export function extensionOf(name) {
  const dot = String(name).lastIndexOf(".");
  return dot === -1 ? "" : String(name).slice(dot + 1).toLowerCase();
}

export function kindOf(file) {
  const ext = extensionOf(file.name);
  if (ext === "pdf" || file.type === "application/pdf") return "pdf";
  if (imageMime(file)) return "image";
  if (textExtensions.has(ext) || (file.type || "").startsWith("text/")) return "text";
  return "unsupported";
}

export function imageMime(file) {
  const type = String(file.type || "").toLowerCase();
  if (Object.values(imageTypes).includes(type)) return type;
  return imageTypes[extensionOf(file.name)] || "";
}

export async function shrinkImage(file, win = globalThis) {
  try {
    if (!win.createImageBitmap || !win.document || file.type === "image/heic" || file.type === "image/heif") return file;
    const bitmap = await win.createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 1.5 * 1048576) {
      bitmap.close?.();
      return file;
    }
    const canvas = win.document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}

export function labelled(name, text) {
  return `[File: ${name}]\n${text.trim()}`;
}

export function fileLabel(text) {
  const match = /^\[File: ([^\]\n]{1,200})\]\n/.exec(text);
  return match ? match[1] : null;
}

export async function readFile(file, { fetchImpl = fetch, pdfBytes = 15 * 1024 * 1024, imageBytes = 10 * 1024 * 1024, images = true, shrink = shrinkImage } = {}) {
  const kind = kindOf(file);
  if (kind === "unsupported") return { ok: false, message: `${file.name}: only PDF, photo (PNG, JPEG, WebP, HEIC) and text files can be added. Word files can be saved as PDF first.` };
  if (kind === "text") {
    if (file.size > MAX_TEXT_FILE_BYTES) return { ok: false, message: `${file.name} is larger than 2 MB.` };
    const text = (await file.text()).replace(/\u0000/g, "");
    if (!text.trim()) return { ok: false, message: `${file.name} is empty.` };
    return { ok: true, text: labelled(file.name, text) };
  }
  if (kind === "image") {
    if (!images) return { ok: false, message: `${file.name}: reading photos needs the Gemini key.` };
    const prepared = await shrink(file);
    if (prepared.size > imageBytes) return { ok: false, message: `${file.name} is larger than ${Math.round(imageBytes / 1048576)} MB.` };
    const mime = prepared === file ? imageMime(file) : prepared.type || "image/jpeg";
    try {
      const response = await fetchImpl("/api/extract-image", { method: "POST", headers: { "Content-Type": mime }, body: prepared });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return { ok: false, message: `${file.name}: ${data.error || "could not be read."}` };
      return { ok: true, text: labelled(file.name, data.text) };
    } catch {
      return { ok: false, message: `${file.name}: could not reach the server.` };
    }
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
