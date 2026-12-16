"use client";

import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";
import type { SimpleDocEditorProps } from "./simpledoc-editor";

/**
 * simple.docs editor — lazily loaded, client-only. Mirrors
 * `pdf-viewer-lazy.tsx`: the editor pulls in Tiptap + Yjs +
 * @hocuspocus/provider, none of which can run during SSR, so it is
 * `ssr: false` and code-split out of the initial workspace bundle.
 */
const SimpleDocEditorDynamic = dynamic(
  () => import("./simpledoc-editor").then((m) => ({ default: m.SimpleDocEditor })),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full flex-1 items-center justify-center">
        <Loader2 size={20} className="animate-spin text-ink-light" />
      </div>
    ),
  }
);

export function SimpleDocEditorLazy(props: SimpleDocEditorProps) {
  return <SimpleDocEditorDynamic {...props} />;
}
