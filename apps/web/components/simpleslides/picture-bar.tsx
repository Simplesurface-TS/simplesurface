"use client";

/**
 * Pictures on a slide, placed by hand (23 Nov): while editing, a bar under the large slide with Add picture, or Replace
 * and Remove for the picture the slide shows. A picture comes from an upload (the workspace's image upload, the same
 * one the canvas uses: PNG, JPG or WebP up to 10 MB) or from an image already in the workspace's files (a logo). The
 * browser sends only which picture goes where; the server reads its bytes, re-encodes them, places the slot and draws
 * the slide again through its guard. Pictures added by hand cost nothing.
 */

import { useMemo, useRef, useState } from "react";
import { ImageIcon, Loader2, Upload } from "lucide-react";
import { Button } from "@simplesurface/ui";
import {
  pictureIdsIn,
  type SimplePictureSource,
  type SimpleSlide,
  type SimpleSlidesChangeReply,
} from "@simplesurface/shared";
import { apiUploadImage } from "@/lib/api";
import { apiSlidePicture, type SlidesT } from "@/lib/api-simpleslides";
import { useDocumentStore } from "@/lib/document-store";

const TYPES = "image/png,image/jpeg,image/webp";
const MAX_BYTES = 10 * 1024 * 1024;

export function PictureBar({
  documentId,
  workspaceId,
  slide,
  version,
  t,
  onSaved,
  onLine,
  refusalText,
  beforeChange,
}: {
  documentId: string;
  workspaceId: string;
  slide: SimpleSlide;
  version: () => number;
  t: SlidesT;
  onSaved: (reply: SimpleSlidesChangeReply) => void;
  onLine: (line: string | null) => void;
  refusalText: (err: unknown) => { text: string };
  /** Typed words saved first (a picture change is a version of its own). */
  beforeChange?: () => Promise<void> | void;
}) {
  const [open, setOpen] = useState<"add" | "replace" | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const docsById = useDocumentStore((s) => s.docsById);
  // The slide's own picture: the cover's, or the first slot its page shows.
  const shown = slide.cover ? (slide.cover.picture ?? null) : (pictureIdsIn(slide.html)[0] ?? null);
  const files = useMemo(
    () =>
      Object.values(docsById)
        .filter(
          (d) =>
            d.workspaceId === workspaceId &&
            d.format === "image" &&
            /^image\/(png|jpeg|webp)$/.test(d.mimeType ?? "")
        )
        .sort((a, b) => a.title.localeCompare(b.title))
        .slice(0, 50),
    [docsById, workspaceId]
  );

  const place = async (from: SimplePictureSource | null) => {
    setOpen(null);
    setBusy(true);
    onLine(from ? t("picture_working") : null);
    try {
      await beforeChange?.();
      const reply = await apiSlidePicture(documentId, {
        slide: slide.id,
        ...(shown ? { slot: shown } : {}),
        from,
        version: version(),
      });
      onSaved(reply);
      onLine(reply.line);
    } catch (err) {
      onLine(refusalText(err).text);
    } finally {
      setBusy(false);
    }
  };

  const upload = async (f: File | undefined) => {
    if (!f) return;
    if (!TYPES.split(",").includes(f.type) || f.size > MAX_BYTES) {
      onLine(t("picture_bad"));
      return;
    }
    setBusy(true);
    try {
      const up = await apiUploadImage(workspaceId, f);
      await place({ image: up.imageId });
    } catch {
      setBusy(false);
      onLine(t("picture_bad"));
    }
  };

  if (slide.end) return null;
  return (
    <div
      data-testid="simpleslides-picture-bar"
      className="relative flex shrink-0 flex-wrap items-center gap-2 border-t border-paper-parchment px-3 py-1.5 text-[12.5px]"
    >
      {busy ? <Loader2 size={13} className="animate-spin text-ink-light" aria-hidden /> : null}
      {shown ? (
        <>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            data-testid="simpleslides-picture-replace"
            disabled={busy}
            aria-expanded={open === "replace"}
            onClick={() => setOpen((o) => (o === "replace" ? null : "replace"))}
          >
            <ImageIcon size={12} aria-hidden className="mr-1" />
            {t("replace_picture")}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            data-testid="simpleslides-picture-remove"
            disabled={busy}
            onClick={() => void place(null)}
          >
            {t("remove_picture")}
          </Button>
        </>
      ) : (
        <Button
          type="button"
          size="xs"
          variant="secondary"
          data-testid="simpleslides-picture-add"
          disabled={busy}
          aria-expanded={open === "add"}
          onClick={() => setOpen((o) => (o === "add" ? null : "add"))}
        >
          <ImageIcon size={12} aria-hidden className="mr-1" />
          {t("add_picture")}
        </Button>
      )}
      <span className="text-ink-light">{t("picture_hint")}</span>
      <input
        ref={file}
        type="file"
        accept={TYPES}
        className="hidden"
        data-testid="simpleslides-picture-file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          setOpen(null);
          void upload(f);
        }}
      />
      {open ? (
        <div
          role="menu"
          className="absolute bottom-full left-3 z-20 mb-1 w-64 rounded-md border border-paper-parchment bg-paper-white py-1 text-[12.5px] text-ink-dark shadow-md"
        >
          <button
            type="button"
            role="menuitem"
            data-testid="simpleslides-picture-upload"
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-paper-cream"
            onClick={() => file.current?.click()}
          >
            <Upload size={12} aria-hidden />
            {t("picture_upload")}
          </button>
          <div className="my-1 border-t border-paper-parchment" />
          <div className="px-3 py-1 text-[11px] uppercase tracking-wide text-ink-light">
            {t("picture_from_files")}
          </div>
          {files.length ? (
            <div className="max-h-48 overflow-y-auto">
              {files.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  role="menuitem"
                  data-testid="simpleslides-picture-doc"
                  className="block w-full truncate px-3 py-1.5 text-left hover:bg-paper-cream"
                  onClick={() => void place({ document: d.id })}
                >
                  {d.title}
                </button>
              ))}
            </div>
          ) : (
            <p className="px-3 py-1.5 text-ink-light">{t("picture_files_empty")}</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
