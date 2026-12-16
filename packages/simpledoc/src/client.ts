/**
 * @simplesurface/simpledoc/client — browser editor extensions.
 *
 * Everything the Tiptap editor needs on top of the shared schema
 * EXCEPT the Collaboration binding: the editor component owns that,
 * because it needs the live `HocuspocusProvider` / `Y.Doc` to
 * configure `Collaboration` and `CollaborationCaret`.
 *
 * This module imports view-plugin extensions (`@tiptap/pm/view`) — it
 * must never be pulled into a server bundle. Import it only from
 * client components.
 */
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { Dropcursor, Gapcursor, Placeholder } from "@tiptap/extensions";
import type { Extensions } from "@tiptap/core";
import type { createLowlight } from "lowlight";
import { coreExtensions } from "./schema.js";
import { UploadPlaceholder } from "./upload-placeholder.js";

export {
  addUploadPlaceholder,
  findUploadPlaceholder,
  removeUploadPlaceholder,
  uploadPlaceholderKey,
} from "./upload-placeholder.js";

export interface EditorExtensionOptions {
  /** A `lowlight` registry instance for code-block syntax highlighting. */
  lowlight: ReturnType<typeof createLowlight>;
  /** Placeholder text for an empty document. */
  placeholder?: string;
}

/**
 * The editor's extension list: the shared schema set, a
 * `lowlight`-configured code block, and the view plugins (placeholder,
 * drop cursor, gap cursor, the "Uploading image…" box). The word count is `wordCount` (serialize.ts).
 */
export function editorExtensions(opts: EditorExtensionOptions): Extensions {
  return [
    ...coreExtensions.filter((ext) => ext.name !== "codeBlock"),
    CodeBlockLowlight.configure({ lowlight: opts.lowlight }),
    Placeholder.configure({
      placeholder: opts.placeholder ?? "Write, or press ‘/’ for commands…",
      showOnlyWhenEditable: true,
    }),
    Dropcursor.configure({ width: 2, class: "simpledoc-dropcursor" }),
    Gapcursor,
    UploadPlaceholder,
  ];
}
