"use client";

import { useEffect, useCallback } from "react";
import { X } from "lucide-react";
import { PdfViewer } from "./pdf-viewer-lazy";
import type { PanelFile } from "@/lib/workspace-store";

interface FullPageViewerProps {
  file: PanelFile;
  onClose: () => void;
}

export function FullPageViewer({ file, onClose }: FullPageViewerProps) {
  // Close on Escape
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    },
    [onClose]
  );

  useEffect(() => {
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  const isPdf = file.mimeType.includes("pdf");

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-paper-cream/95 backdrop-blur-sm">
      {/* Header */}
      <div className="h-12 min-h-[48px] px-4 border-b border-paper-parchment bg-paper-white flex items-center gap-3">
        <span className="text-[14px] font-semibold text-ink-dark truncate flex-1">
          {file.fileName}
        </span>
        <button
          onClick={onClose}
          className="w-8 h-8 flex items-center justify-center rounded-md text-ink-light hover:bg-paper-sand hover:text-ink-dark transition-all duration-fast"
          title="Close (Esc)"
        >
          <X size={16} />
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-hidden flex">
        {isPdf ? (
          <PdfViewer fileId={file.fileId} fileName={file.fileName} workspaceId={file.workspaceId} />
        ) : (
          <div className="flex-1 flex items-center justify-center text-ink-light text-[14px]">
            Full-page view is available for PDF files. Use the side panel for document editing.
          </div>
        )}
      </div>
    </div>
  );
}
