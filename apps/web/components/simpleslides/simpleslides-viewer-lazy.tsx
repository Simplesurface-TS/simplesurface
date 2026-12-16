"use client";

import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";
import type { SimpleSlidesViewerProps } from "./simpleslides-viewer";

const SimpleSlidesViewerDynamic = dynamic(
  () => import("./simpleslides-viewer").then((m) => ({ default: m.SimpleSlidesViewer })),
  {
    ssr: false,
    loading: () => (
      <div className="flex-1 flex items-center justify-center">
        <Loader2 size={20} className="animate-spin text-ink-light" />
      </div>
    ),
  }
);

export function SimpleSlidesViewer(props: SimpleSlidesViewerProps) {
  return <SimpleSlidesViewerDynamic {...props} />;
}
