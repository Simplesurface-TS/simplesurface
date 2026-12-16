"use client";

import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";
import type { PdfViewerProps } from "./pdf-viewer";

const PdfViewerDynamic = dynamic(
  () => import("./pdf-viewer").then((m) => ({ default: m.PdfViewer })),
  {
    ssr: false,
    loading: () => (
      <div className="flex-1 flex items-center justify-center">
        <Loader2 size={20} className="animate-spin text-ink-light" />
      </div>
    ),
  }
);

export function PdfViewer(props: PdfViewerProps) {
  return <PdfViewerDynamic {...props} />;
}
