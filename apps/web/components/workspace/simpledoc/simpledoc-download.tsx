"use client";

/**
 * Download on the simpledoc's toolbar: PDF or Word (.docx), made by the server on request with its citations and its
 * Sources list (GET /documents/:id/download/pdf|docx), saved under the simpledoc's title. Anyone who can open the
 * simpledoc may, a viewer too, as for a deck. A file takes a few seconds, so its item says it is working; a file that
 * can't be made is never saved, and the line says why under the menu.
 */

import { useEffect, useId, useRef, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { useDocumentStore } from "@/lib/document-store";
import {
  saveSimpledoc,
  SIMPLEDOC_EXPORT_FAILED,
  SIMPLEDOC_EXPORTS,
  type SimpledocExport,
} from "@/lib/api-simpledoc-download";

export function SimpledocDownload({ documentId }: { documentId: string }) {
  const title = useDocumentStore((s) => s.docsById[documentId]?.title ?? "");
  const [open, setOpen] = useState(false);
  const [making, setMaking] = useState<SimpledocExport | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const menuId = useId();
  const wrap = useRef<HTMLSpanElement>(null);

  // A click outside closes the menu (and its line).
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) {
        setOpen(false);
        setLine(null);
      }
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  const make = async (format: SimpledocExport) => {
    if (making) return;
    setLine(null);
    setMaking(format);
    try {
      await saveSimpledoc(documentId, title, format);
      setOpen(false);
    } catch (err) {
      setLine(err instanceof Error && err.message ? err.message : SIMPLEDOC_EXPORT_FAILED[format]);
    } finally {
      setMaking(null);
    }
  };

  const item =
    "flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-paper-cream focus-visible:bg-paper-cream focus-visible:outline-none disabled:opacity-60";
  return (
    <span ref={wrap} className="relative ml-1 inline-flex shrink-0">
      <button
        type="button"
        title="Download"
        aria-label="Download"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        data-testid="simpledoc-download"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
        className="flex h-6 w-6 items-center justify-center rounded text-ink-medium transition-colors hover:bg-paper-sand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
      >
        {making ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
      </button>
      {open ? (
        <div
          id={menuId}
          role="menu"
          tabIndex={-1}
          aria-label="Download as"
          data-testid="simpledoc-download-menu"
          className="absolute right-0 top-full z-30 mt-1 w-56 rounded-md border border-paper-parchment bg-paper-white py-1 text-[12.5px] text-ink-dark shadow-md"
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
          }}
        >
          {SIMPLEDOC_EXPORTS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="menuitem"
              data-testid={`simpledoc-download-${f.id}`}
              className={item}
              disabled={!!making}
              onClick={() => void make(f.id)}
            >
              {making === f.id ? (
                <>
                  <Loader2 size={12} aria-hidden className="animate-spin" />
                  {f.making}
                </>
              ) : (
                f.label
              )}
            </button>
          ))}
          {line ? (
            <p
              role="status"
              data-testid="simpledoc-download-line"
              className="border-t border-paper-parchment px-3 pb-1 pt-1.5 text-[12px] text-ink-medium"
            >
              {line}
            </p>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}
