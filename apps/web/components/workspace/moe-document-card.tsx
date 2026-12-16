"use client";

/**
 * MoeDocumentCard — a file the assistant made in a turn (e.g. the .pptx from "Create slides"), shown under that
 * turn's prose. It is built from the message's saved `document` segment, so a conversation reopened from History
 * shows the same card a live run does. "Open" brings the file up as a tab; it does not fetch anything itself.
 */

import { type ReactNode } from "react";
import { FileText } from "lucide-react";
import { OfficeIcon } from "@/components/icons/office-icon";
import type { CreatedDocument } from "@/lib/message-segments";

function formatIcon(format: CreatedDocument["format"]) {
  if (format === "docx") return <OfficeIcon kind="word" size={14} />;
  if (format === "pptx") return <OfficeIcon kind="ppt" size={14} />;
  if (format === "xlsx") return <OfficeIcon kind="excel" size={14} />;
  if (format === "simpledoc") return <OfficeIcon kind="simpledoc" size={14} />;
  return <FileText size={14} className="text-ink-medium" />;
}

export interface MoeDocumentCardProps extends CreatedDocument {
  onOpen: (documentId: string) => void;
}

export function MoeDocumentCard({
  documentId,
  title,
  format,
  onOpen,
}: MoeDocumentCardProps): ReactNode {
  return (
    <div
      data-testid="moe-document-card"
      data-document-id={documentId}
      className="mt-1.5 flex items-center gap-2 rounded-md border border-paper-parchment bg-paper-cream px-2.5 py-2"
    >
      <span className="flex-shrink-0">{formatIcon(format)}</span>
      <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink-dark">{title}</span>
      <button
        type="button"
        data-testid="moe-document-open"
        onClick={() => onOpen(documentId)}
        aria-label={`Open ${title}`}
        className="flex min-h-[28px] flex-shrink-0 items-center rounded border border-paper-parchment bg-paper-white px-2.5 py-1.5 text-[12px] font-body text-ink-dark hover:bg-paper-sand transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
      >
        Open
      </button>
    </div>
  );
}
