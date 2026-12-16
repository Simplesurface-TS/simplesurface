/**
 * docx-extract — headless DOCX → structured text for LLM ingest.
 *
 * Pass 29: the `read_document` Moe tool used to read the Slate AST
 * directly off the documents row. With SuperDoc, documents live as
 * DOCX byte buffers on GCS, so we fetch the bytes and run them
 * through mammoth to get a structured representation Claude can
 * reason about.
 *
 * We emit HTML (via mammoth's `convertToHtml`) rather than raw text
 * because headings, lists, and tables survive the round-trip cleanly
 * and Claude reads HTML naturally. Raw text would flatten everything
 * into one paragraph and lose "the section titled X" / "the row for
 * Y" addressability.
 *
 * Mammoth is a battle-tested, permissive-license (BSD-2) converter;
 * dozens of lines vs. reimplementing OOXML parsing ourselves. Runs
 * fully in Node — no DOM, no workers.
 */

import mammoth from "mammoth";

export interface DocxExtractResult {
  /** Structured HTML extracted from the DOCX — headings, lists, tables. */
  html: string;
  warnings: string[];
}

/**
 * Convert a DOCX byte buffer to HTML. Swallows mammoth warnings
 * and returns them as strings so the caller can log them without
 * throwing — partial extraction is always better than none for
 * `read_document`.
 */
export async function extractDocxToHtml(
  bytes: ArrayBuffer | Uint8Array | Buffer
): Promise<DocxExtractResult> {
  const buffer = toNodeBuffer(bytes);
  try {
    const result = await mammoth.convertToHtml({ buffer });
    return {
      html: result.value ?? "",
      warnings: (result.messages ?? []).map(
        (m: { type: string; message: string }) => `${m.type}: ${m.message}`
      ),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { html: "", warnings: [`extract_threw: ${message}`] };
  }
}

function toNodeBuffer(input: ArrayBuffer | Uint8Array | Buffer): Buffer {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input);
  return Buffer.from(new Uint8Array(input));
}
