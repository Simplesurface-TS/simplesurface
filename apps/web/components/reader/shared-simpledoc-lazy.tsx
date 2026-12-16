"use client";

import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";
import type { SharedSimpleDocProps } from "./shared-simpledoc";

/** The read-only simpledoc page — client-only and split out, like the editor (Tiptap cannot run during SSR). */
const SharedSimpleDocDynamic = dynamic(
  () => import("./shared-simpledoc").then((m) => ({ default: m.SharedSimpleDoc })),
  {
    ssr: false,
    loading: () => (
      <div className="flex flex-1 items-center justify-center py-16">
        <Loader2 size={20} className="animate-spin text-ink-light" />
      </div>
    ),
  }
);

export function SharedSimpleDocLazy(props: SharedSimpleDocProps) {
  return <SharedSimpleDocDynamic {...props} />;
}
