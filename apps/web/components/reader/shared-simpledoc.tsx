"use client";

import { useMemo } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { common, createLowlight } from "lowlight";
import { editorExtensions } from "@simplesurface/simpledoc/client";
import { withChartView } from "@/components/workspace/simpledoc/chart-node-view";
import { publicImageJSON } from "./shared-simpledoc-images";

/**
 * A shared simpledoc, read-only, on the public `/r/<token>` page.
 *
 * The same schema and chart view the editor uses (headings, tables, charts drawn from their tables, pictures, the
 * numbered citations and the Sources list), with no collaboration connection, no toolbar, no comments and
 * `editable: false`. The content is the document as it is now, read once from the share route; pictures load from the
 * share's own picture route (no sign-in). A plain click on a web link opens it in a new tab — the in-app source reader
 * needs a workspace, which a visitor does not have.
 */
export interface SharedSimpleDocProps {
  token: string;
  json: Record<string, unknown>;
}

const lowlight = createLowlight(common);

/** True for an absolute web url. */
function webHref(target: EventTarget | null): string | null {
  const anchor = target instanceof Element ? target.closest<HTMLAnchorElement>("a[href]") : null;
  const href = anchor?.getAttribute("href");
  if (!href) return null;
  try {
    const { protocol } = new URL(href);
    return protocol === "http:" || protocol === "https:" ? href : null;
  } catch {
    return null;
  }
}

export function SharedSimpleDoc({ token, json }: SharedSimpleDocProps) {
  const content = useMemo(() => publicImageJSON(json, token), [json, token]);
  const editor = useEditor(
    {
      immediatelyRender: false,
      editable: false,
      extensions: withChartView(editorExtensions({ lowlight })),
      content,
      editorProps: {
        attributes: { class: "simpledoc-prose", "data-testid": "shared-simpledoc-prose" },
        handleDOMEvents: {
          click: (_view, event) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
              return false;
            }
            const href = webHref(event.target);
            if (!href) return false;
            event.preventDefault();
            window.open(href, "_blank", "noopener,noreferrer");
            return true;
          },
        },
      },
    },
    [content]
  );

  return (
    <div
      className="mx-auto w-full max-w-[720px] px-4 py-8 sm:px-8 sm:py-10"
      data-testid="shared-simpledoc"
    >
      <EditorContent editor={editor} />
    </div>
  );
}
