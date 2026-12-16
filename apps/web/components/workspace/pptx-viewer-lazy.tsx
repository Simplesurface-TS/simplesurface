"use client";

import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";
import type { PptxViewerProps } from "./pptx-viewer";

// Sprint 31 (A.2): re-export the prop type so doc-panel's multi-mount
// can `import type { PptxViewerProps }` from the lazy module if it
// chooses, and so consumers of `<PptxViewer isHidden={...} />` see
// the isHidden prop on the dynamic component's TS surface (next/dynamic
// otherwise narrows the props to {} which would silently drop the prop).
const PptxViewerDynamic = dynamic<PptxViewerProps>(
  () => import("./pptx-viewer").then((m) => ({ default: m.PptxViewer })),
  {
    ssr: false,
    loading: () => (
      <div className="flex-1 flex items-center justify-center">
        <Loader2 size={20} className="animate-spin text-ink-light" />
      </div>
    ),
  }
);

export type { PptxViewerProps };

export function PptxViewer(props: PptxViewerProps) {
  return <PptxViewerDynamic {...props} />;
}
