/**
 * The document sub-agents, one per format (DOC-ENGINE.md §3), for files made from the report. Excel is made from the
 * chat by the file maker (apps/api/src/file-maker), not by an agent here. PDF has none: the document server converts
 * only stored documents (LEAD-CONTRACT.md §4).
 */
import type { FileFormat } from "@simplesurface/shared";
import { makerFormats } from "../file-maker/formats.js";
import { docxAgent } from "./docx.js";
import { pptxAgent } from "./pptx.js";
import type { DocumentAgent } from "./types.js";

const AGENTS: Partial<Record<FileFormat, DocumentAgent>> = {
  docx: docxAgent,
  pptx: pptxAgent,
};

export function agentFor(format: FileFormat): DocumentAgent | null {
  return AGENTS[format] ?? null;
}

/** Formats this server can make (from the report or from the chat), in the order the "another format" link names them. */
export function madeFormats(): FileFormat[] {
  const fromChat = makerFormats() as string[];
  return (["pptx", "docx", "xlsx"] as const).filter((f) => !!AGENTS[f] || fromChat.includes(f));
}

/** What a file of the report is, so an offer never reads as a file of the chat: "Word file of the report". */
export const FILE_OF_REPORT: Record<FileFormat, string> = {
  pptx: "Slides of the simpledoc",
  docx: "DOCX file of the simpledoc",
  xlsx: "XLSX workbook from the chat",
};

export type { DocumentAgent } from "./types.js";
