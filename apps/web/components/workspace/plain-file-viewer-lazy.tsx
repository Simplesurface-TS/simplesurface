"use client";

import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";
import type { PlainFileViewerProps } from "./plain-file-viewer";

const PlainFileViewerDynamic = dynamic(
  () => import("./plain-file-viewer").then((m) => ({ default: m.PlainFileViewer })),
  {
    ssr: false,
    loading: () => (
      <div className="flex-1 flex items-center justify-center">
        <Loader2 size={20} className="animate-spin text-ink-light" />
      </div>
    ),
  }
);

export function PlainFileViewer(props: PlainFileViewerProps) {
  return <PlainFileViewerDynamic {...props} />;
}
