"use client";

/**
 * Wave 1 — the files Moe will read with the next message: uploaded with the paperclip (or dropped), or picked from
 * the @-menu. One chip per file with its name and, while it matters, its state in plain words. Removing a chip
 * removes the file from the message (an uploaded file stays in the workspace).
 *
 * Images keep their own thumbnail strip (moe-attachment-strip.tsx); they are sent inline, not uploaded.
 */

import { FileText, Loader2, X } from "lucide-react";
import { cn } from "@simplesurface/ui";
import {
  FILE_EXCEEDS_UPLOAD_LIMIT,
  MAX_UPLOAD_BYTES,
  MOE_READABLE_UPLOADS,
  UPLOAD_LIMIT_TEXT,
  uploadTooBigLine,
} from "@simplesurface/shared";
import { UploadError } from "@/lib/upload-errors";

/** At most this many files per message (the API's limit), besides images. */
export const MOE_MAX_FILES = 5;

/** What the paperclip accepts besides images: every file kind Moe can read. */
export const MOE_FILE_ACCEPT = Object.keys(MOE_READABLE_UPLOADS)
  .map((ext) => `.${ext}`)
  .join(",");

/** The workspace upload limit: the one shared 30 MB (Cloud Run refuses a request over 32 MiB). */
export const MOE_MAX_UPLOAD_BYTES = MAX_UPLOAD_BYTES;

/** A chip's words for a file over the limit: names the file and its size. */
export const tooBigChipText = (file: Pick<File, "name" | "size">): string =>
  uploadTooBigLine(file.name, file.size);

/** Plain words for a failed upload, from the upload API's error. */
export function uploadFailureText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  // The upload calls word a connection failure and a size refusal themselves, naming the file.
  if (err instanceof UploadError) return err.message;
  if (new RegExp(`${FILE_EXCEEDS_UPLOAD_LIMIT}|too large|413`, "i").test(msg))
    return `The file is larger than ${UPLOAD_LIMIT_TEXT}.`;
  if (/file_type_not_allowed/.test(msg)) return "This kind of file can't be uploaded.";
  return "The upload failed. Try again.";
}

export interface StagedFile {
  /** Local id for keying and removal. */
  id: string;
  name: string;
  /** uploading → ready (has documentId) or failed (has error). An @-mentioned file starts ready. */
  status: "uploading" | "ready" | "failed";
  /** The workspace document Moe reads, once there is one. */
  documentId?: string;
  /** Plain words for a failed upload. */
  error?: string;
}

/** The documents to send with the message: ready files only, each once, in order. */
export function readyDocumentIds(files: StagedFile[]): string[] {
  const ids: string[] = [];
  for (const f of files) {
    if (f.status === "ready" && f.documentId && !ids.includes(f.documentId)) ids.push(f.documentId);
  }
  return ids;
}

const STATUS_LABEL: Record<StagedFile["status"], string | null> = {
  uploading: "Uploading…",
  ready: null,
  failed: "Couldn't upload",
};

interface MoeFileChipsProps {
  files: StagedFile[];
  onRemove: (id: string) => void;
}

export function MoeFileChips({ files, onRemove }: MoeFileChipsProps) {
  if (files.length === 0) return null;
  return (
    <ul
      data-testid="moe-file-chips"
      aria-label="Files Moe will read"
      className="px-3.5 pt-1.5 pb-1 flex flex-wrap items-center gap-1 border-t border-paper-parchment bg-paper-cream/30 flex-shrink-0"
    >
      {files.map((f) => {
        const label = STATUS_LABEL[f.status];
        return (
          <li
            key={f.id}
            data-testid={`moe-file-chip-${f.id}`}
            data-status={f.status}
            title={f.status === "failed" && f.error ? `${f.name}: ${f.error}` : f.name}
            className={cn(
              "inline-flex min-w-0 max-w-[150px] items-center gap-1 rounded-full border px-1.5 py-px text-[11px] leading-5",
              f.status === "failed"
                ? "border-semantic-error/40 bg-semantic-error/5 text-ink-dark"
                : "border-paper-parchment bg-paper-white text-ink-dark"
            )}
          >
            {f.status === "uploading" ? (
              <Loader2
                size={12}
                className="flex-shrink-0 animate-spin text-ink-light"
                aria-hidden
              />
            ) : (
              <FileText size={12} className="flex-shrink-0 text-ink-medium" aria-hidden />
            )}
            <span className="truncate">{f.name}</span>
            {label && (
              <span
                data-testid={`moe-file-chip-status-${f.id}`}
                className={cn(
                  "flex-shrink-0 text-[11px]",
                  f.status === "failed" ? "text-semantic-error" : "text-ink-light"
                )}
              >
                {label}
              </span>
            )}
            <button
              type="button"
              onClick={() => onRemove(f.id)}
              aria-label={`Remove ${f.name}`}
              data-testid={`moe-file-chip-remove-${f.id}`}
              className="flex-shrink-0 rounded-sm text-ink-light hover:text-ink-dark cursor-pointer"
            >
              <X size={12} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
