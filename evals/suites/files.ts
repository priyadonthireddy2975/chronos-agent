import { ExtractError, pdfToText, tidy } from "../../src/extract.js";
import { fileLabel, kindOf, labelled, readFile } from "../../public/js/files.js";
import type { Register } from "./util.js";

function makePdf(lines: string[]) {
  const content = lines.length ? `BT /F1 12 Tf 72 720 Td ${lines.map((l, i) => `${i ? "0 -16 Td " : ""}(${l}) Tj`).join(" ")} ET` : "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}

const fakeFile = (name: string, body: string | Uint8Array, type = "") => ({ name, type, size: typeof body === "string" ? body.length : body.length, text: async () => String(body) });

export default function register(test: Register) {
  test("files: text is pulled out of a real PDF", async () => {
    const out = await pdfToText(makePdf(["Quarterly report for Neon", "Revenue grew twelve percent"]));
    return out.pages === 1 && /Quarterly report for Neon/.test(out.text) && /Revenue grew twelve percent/.test(out.text);
  });
  test("files: a file that is not a PDF is refused with a plain message", async () => {
    try {
      await pdfToText(new TextEncoder().encode("hello, not a pdf"));
      return false;
    } catch (error) {
      return error instanceof ExtractError && error.status === 415 && /not a PDF/.test(error.message);
    }
  });
  test("files: a damaged PDF and a PDF with no text layer are reported, not thrown as crashes", async () => {
    const damaged = new TextEncoder().encode("%PDF-1.4\ngarbage that is not a document");
    let a = false;
    let b = false;
    try {
      await pdfToText(damaged);
    } catch (error) {
      a = error instanceof ExtractError && error.status === 422;
    }
    try {
      await pdfToText(makePdf([]));
    } catch (error) {
      b = error instanceof ExtractError && error.status === 422 && /no selectable text/.test(error.message);
    }
    return a && b;
  });
  test("files: extracted text is tidied without losing paragraphs", () => tidy("a  \r\n\r\n\r\n\r\nb \n") === "a\n\nb");
  test("files: file kinds are recognised by extension or type, and Word files are not guessed at", () => {
    return kindOf({ name: "a.PDF", type: "" }) === "pdf" && kindOf({ name: "x", type: "application/pdf" }) === "pdf" && kindOf({ name: "n.md", type: "" }) === "text" && kindOf({ name: "d.csv", type: "text/csv" }) === "text" && kindOf({ name: "r.docx", type: "" }) === "unsupported" && kindOf({ name: "p.png", type: "image/png" }) === "image" && kindOf({ name: "IMG_1.HEIC", type: "" }) === "image" && kindOf({ name: "x.gif", type: "image/gif" }) === "unsupported";
  });
  test("files: a file label survives the round trip and ordinary pasted text is not mistaken for a file", () => {
    const text = labelled("notes.txt", "  hello\nworld ");
    return text === "[File: notes.txt]\nhello\nworld" && fileLabel(text) === "notes.txt" && fileLabel("[File: x") === null && fileLabel("plain pasted text") === null;
  });
  test("files: a text file is read with its name, empty and oversized ones are refused", async () => {
    const ok: any = await readFile(fakeFile("a.txt", "some notes here") as any);
    const empty: any = await readFile(fakeFile("b.txt", "   ") as any);
    const big: any = await readFile({ ...fakeFile("c.txt", "x"), size: 3 * 1024 * 1024 } as any);
    const word: any = await readFile(fakeFile("d.docx", "x") as any);
    return ok.ok && ok.text === "[File: a.txt]\nsome notes here" && !empty.ok && /empty/.test(empty.message) && !big.ok && /2 MB/.test(big.message) && !word.ok && /PDF/.test(word.message);
  });
  test("files: a PDF is sent to the server and its text comes back labelled; server errors are shown plainly", async () => {
    let seen: any = null;
    const good: any = await readFile(fakeFile("r.pdf", new Uint8Array([37, 80, 68, 70])) as any, {
      fetchImpl: (async (url: string, init: any) => {
        seen = { url, type: init.headers["Content-Type"] };
        return { ok: true, json: async () => ({ text: "Report text" }) };
      }) as any,
    });
    const bad: any = await readFile(fakeFile("s.pdf", new Uint8Array([1])) as any, { fetchImpl: (async () => ({ ok: false, json: async () => ({ error: "This PDF has no selectable text." }) })) as any });
    const down: any = await readFile(fakeFile("t.pdf", new Uint8Array([1])) as any, {
      fetchImpl: (async () => {
        throw new Error("offline");
      }) as any,
    });
    return good.ok && good.text === "[File: r.pdf]\nReport text" && seen.url === "/api/extract" && seen.type === "application/pdf" && !bad.ok && /no selectable text/.test(bad.message) && !down.ok && /reach the server/.test(down.message);
  });
}
