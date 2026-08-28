import mammoth from "mammoth";
import readXlsxFile from "read-excel-file/node";
import { unzipSync, strFromU8 } from "fflate";
import { htmlToText } from "html-to-text";
import PostalMime from "postal-mime";
import { extractText, getDocumentProxy } from "unpdf";

export interface ParsedPage {
  page: number;
  text: string;
}

export interface ParsedDocument {
  /** Full normalized plain text. */
  text: string;
  /** Present when the format has a real page model (currently PDF only). */
  pages?: ParsedPage[];
  meta: Record<string, unknown>;
}

export interface DocumentParser {
  readonly name: string;
  readonly extensions: string[];
  parse(buffer: Buffer, filename: string): Promise<ParsedDocument>;
}

/** Collapse whitespace noise while preserving paragraph and line structure. */
export function normalizeText(input: string): string {
  return input
    .replace(/\r\n?/g, "\n")
    .replace(/[\u00A0\u1680\u2000-\u200B\u202F\u205F\u3000\uFEFF]/g, " ")
    .replace(/\x00/g, "")
    // strip control chars except tab/newline
    .replace(/[\x01-\x08\x0B\x0C\x0E-\x1F]/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const pdfParser: DocumentParser = {
  name: "pdf",
  extensions: ["pdf"],
  async parse(buffer) {
    const proxy = await getDocumentProxy(new Uint8Array(buffer));
    const { totalPages, text } = await extractText(proxy, { mergePages: false });
    const pages: ParsedPage[] = text.map((t, i) => ({
      page: i + 1,
      text: normalizeText(t),
    }));
    return {
      text: pages.map((p) => p.text).join("\n\n"),
      pages,
      meta: { totalPages },
    };
  },
};

const docxParser: DocumentParser = {
  name: "docx",
  extensions: ["docx"],
  async parse(buffer) {
    const { value } = await mammoth.extractRawText({ buffer });
    return { text: normalizeText(value), meta: {} };
  },
};

const xlsxParser: DocumentParser = {
  name: "xlsx",
  extensions: ["xlsx", "xls"],
  async parse(buffer) {
    const sheets = await readXlsxFile(buffer);
    const parts: string[] = [];
    for (const sheet of sheets) {
      const rows = sheet.data
        .map((row) =>
          row
            .map((cell) => (cell === null || cell === undefined ? "" : String(cell)))
            .join(" | "),
        )
        .filter((line) => line.replace(/[ |]/g, "").length > 0);
      if (rows.length === 0) continue;
      parts.push(`## Sheet: ${sheet.sheet}\n${rows.join("\n")}`);
    }
    return { text: normalizeText(parts.join("\n\n")), meta: { sheets: sheets.length } };
  },
};

const pptxParser: DocumentParser = {
  name: "pptx",
  extensions: ["pptx"],
  async parse(buffer) {
    const files = unzipSync(new Uint8Array(buffer));
    const slidePaths = Object.keys(files)
      .filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)\.xml/)![1]);
        const nb = Number(b.match(/slide(\d+)\.xml/)![1]);
        return na - nb;
      });

    const slides = slidePaths.map((path, idx) => {
      const xml = strFromU8(files[path]);
      const runs = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) =>
        m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"),
      );
      return `## Slide ${idx + 1}\n${runs.join(" ").replace(/\s+/g, " ").trim()}`;
    });

    return { text: normalizeText(slides.join("\n\n")), meta: { slides: slides.length } };
  },
};

const htmlParser: DocumentParser = {
  name: "html",
  extensions: ["html", "htm"],
  async parse(buffer) {
    const text = htmlToText(buffer.toString("utf8"), {
      wordwrap: false,
      selectors: [
        { selector: "a", options: { ignoreHref: true } },
        { selector: "img", format: "skip" },
      ],
    });
    return { text: normalizeText(text), meta: {} };
  },
};

const emailParser: DocumentParser = {
  name: "email",
  extensions: ["eml"],
  async parse(buffer) {
    const email = await PostalMime.parse(buffer);
    const header = [
      email.subject && `Subject: ${email.subject}`,
      email.from?.address && `From: ${email.from.name ?? ""} <${email.from.address}>`,
      email.to?.length &&
        `To: ${email.to.map((t) => t.address).filter(Boolean).join(", ")}`,
      email.date && `Date: ${email.date}`,
    ]
      .filter(Boolean)
      .join("\n");
    const body =
      email.text ??
      (email.html ? htmlToText(email.html, { wordwrap: false }) : "");
    return { text: normalizeText(`${header}\n\n${body}`), meta: {} };
  },
};

const plainParser: DocumentParser = {
  name: "text",
  extensions: ["txt", "md", "markdown", "csv", "tsv", "log", "json", "text"],
  async parse(buffer) {
    return { text: normalizeText(buffer.toString("utf8")), meta: {} };
  },
};

const PARSERS: DocumentParser[] = [
  pdfParser,
  docxParser,
  xlsxParser,
  pptxParser,
  htmlParser,
  emailParser,
  plainParser,
];

export const SUPPORTED_EXTENSIONS: string[] = [
  ...new Set(PARSERS.flatMap((p) => p.extensions)),
].sort();

export function getExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot === -1 ? "" : filename.slice(dot + 1).toLowerCase();
}

export function getParser(filename: string): DocumentParser {
  const ext = getExtension(filename);
  const parser = PARSERS.find((p) => p.extensions.includes(ext));
  if (!parser) {
    throw new Error(
      `Unsupported file type ".${ext || "?"}". Supported: ${SUPPORTED_EXTENSIONS.join(", ")}`,
    );
  }
  return parser;
}

export async function parseDocument(
  buffer: Buffer,
  filename: string,
): Promise<ParsedDocument> {
  const parsed = await getParser(filename).parse(buffer, filename);
  if (!parsed.text.trim()) {
    throw new Error(
      "No extractable text found. Scanned/image-only documents need an OCR step (not enabled).",
    );
  }
  return parsed;
}
