"use client";

/**
 * Sprint 36C — multimodal Moe input (Phase 1 MVP).
 *
 * Renders the row of staged-image thumbnail chips that sits ABOVE
 * the Moe textarea when the analyst has attached images via paste
 * or paperclip. Each chip is a 48×48 preview with a small file-size
 * caption and an X button to remove the attachment.
 *
 * # Why a separate file
 *
 * `moe-prompt.tsx` is already pushing 2.2k lines; isolating the
 * presentational component here means the unit-test for chip
 * rendering doesn't have to mount the full MoePrompt (and its
 * ~20 stores + react-markdown). Also matches the pattern Sprint
 * 35C established when MoeSkillRunChips was extracted.
 *
 * # Render shape
 *
 *   <ul role="list" data-testid="moe-attachment-strip">
 *     <li data-testid="moe-attachment-{id}">
 *       <img src={previewUrl} alt={`Attachment ${i+1}`} />
 *       <span>{sizeLabel}</span>
 *       <button aria-label={`Remove ${i+1}`}>×</button>
 *     </li>
 *     ...
 *   </ul>
 *
 * Returns null when the strip is empty so the input row collapses
 * back to its single-row layout (no empty container artefact).
 */

import { X } from "lucide-react";

/**
 * One staged image attachment in chat-input local state. Lives on
 * the MoePrompt component (not in a shared store) — it's transient
 * per send and shouldn't hydrate from disk.
 *
 * `previewUrl` is an `URL.createObjectURL(file)` blob URL the
 * caller is responsible for revoking when the attachment is
 * removed or after submit.
 */
export interface StagedAttachment {
  /** Stable id (uuid or random) for keying + remove targeting. */
  id: string;
  /** Original File handle — kept so we can re-read bytes at submit. */
  file: File;
  /** ObjectURL for inline preview. Caller revokes on remove/submit. */
  previewUrl: string;
  /** Cached size in MB to one decimal for chip caption. */
  sizeMB: number;
}

interface MoeAttachmentStripProps {
  attachments: StagedAttachment[];
  onRemove: (id: string) => void;
}

/**
 * Format a megabyte count for the chip caption. Sub-MB shows in
 * KB so a 200 KB screenshot doesn't render as "0.2 MB".
 */
export function formatAttachmentSize(sizeMB: number): string {
  if (sizeMB < 0.1) {
    const kb = Math.max(1, Math.round(sizeMB * 1024));
    return `${kb} KB`;
  }
  return `${sizeMB.toFixed(1)} MB`;
}

export function MoeAttachmentStrip({ attachments, onRemove }: MoeAttachmentStripProps) {
  if (attachments.length === 0) return null;
  return (
    <ul
      data-testid="moe-attachment-strip"
      className="px-3.5 pt-2 pb-1 flex gap-2 flex-wrap border-t border-paper-parchment bg-paper-cream/30 flex-shrink-0"
    >
      {attachments.map((a, i) => (
        <li
          key={a.id}
          data-testid={`moe-attachment-${a.id}`}
          className="relative group flex flex-col items-center gap-0.5"
        >
          <div className="relative w-12 h-12 rounded-md overflow-hidden border border-paper-parchment bg-paper-sand">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={a.previewUrl}
              alt={`Attachment ${i + 1}`}
              className="w-full h-full object-cover"
            />
            <button
              type="button"
              onClick={() => onRemove(a.id)}
              aria-label={`Remove attachment ${i + 1}`}
              data-testid={`moe-attachment-remove-${a.id}`}
              className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-ink-dark text-paper-cream flex items-center justify-center hover:bg-semantic-error transition-colors duration-fast cursor-pointer opacity-0 group-hover:opacity-100 focus:opacity-100"
            >
              <X size={10} />
            </button>
          </div>
          <span className="text-[9px] text-ink-light font-mono">
            {formatAttachmentSize(a.sizeMB)}
          </span>
        </li>
      ))}
    </ul>
  );
}
