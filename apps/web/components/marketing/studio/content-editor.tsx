"use client";

/**
 * Content Studio rich-text editor.
 *
 * A standalone Tiptap (v3) editor for the marketing content engine,
 * mirroring the canvas text-block setup (StarterKit + Placeholder, the
 * v3 bundle that ships Link) but tuned for an always-editable admin
 * authoring surface rather than a click-to-edit canvas node.
 *
 * It surfaces the document to the parent in BOTH shapes the write API
 * needs: `bodyJson` (editor.getJSON()) and `bodyHtml` (editor.getHTML()).
 * The parent owns persistence, so we report on every change via
 * `onChange`. Initial content seeds from a passed `bodyJson` (the edit
 * page hydrates a saved doc; the new page passes `null` for an empty
 * doc). The toolbar is a fixed bar above the prose — discoverable
 * formatting for an admin who may not know markdown shortcuts.
 *
 * Styling is deliberately neutral (gray/white admin chrome), NOT the
 * marketing palette — this is an internal tool. Inline body images are
 * out of scope for v1; the cover image is handled separately by the
 * parent via upload.
 */

import { useEffect, useState } from "react";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import {
  Bold,
  Italic,
  Code,
  Link2,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  Quote,
} from "lucide-react";
import type { ComponentType } from "react";
import { MARKETING_PROSE_CLASS } from "../marketing-prose";

import { PromptDialog } from "@/components/ui/prompt-dialog";

export interface ContentEditorChange {
  /** ProseMirror document — persisted as `bodyJson`. */
  json: Record<string, unknown>;
  /** Rendered HTML — persisted as `bodyHtml`. */
  html: string;
}

interface ContentEditorProps {
  /**
   * Seed content as a ProseMirror JSON document. `null` (or an empty
   * doc) starts from `initialHtml` if present, else empty. Hydrated
   * once on mount — later prop changes are ignored unless the editor is
   * still empty (the edit row arrives a tick after mount).
   */
  initialJson: Record<string, unknown> | null;
  /**
   * Fallback seed as an HTML string. Used when `initialJson` has no
   * real content — e.g. seeded rows store `bodyJson = {}` and carry
   * their content in `bodyHtml`. Tiptap parses the HTML on load and the
   * first save then persists a proper `bodyJson`.
   */
  initialHtml?: string;
  onChange: (change: ContentEditorChange) => void;
}

/**
 * A ProseMirror doc is only "real" if it has a non-empty content array;
 * a seeded `{}` or `{type:"doc",content:[]}` is not, so we fall back to
 * the HTML seed in that case.
 */
function hasDocContent(json: Record<string, unknown> | null): boolean {
  const content = (json as { content?: unknown } | null)?.content;
  return Array.isArray(content) && content.length > 0;
}

export function ContentEditor({ initialJson, initialHtml, onChange }: ContentEditorProps) {
  const editor = useEditor({
    // Next SSR safety — defer first render to the client so the editor
    // markup matches between server and hydration (mirrors the canvas
    // text-block editor).
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        link: {
          openOnClick: false,
          autolink: true,
          HTMLAttributes: {
            rel: "noopener noreferrer",
            target: "_blank",
            class: "underline text-blue-700",
          },
        },
      }),
      Placeholder.configure({ placeholder: "Write the content body…" }),
    ],
    content: hasDocContent(initialJson) ? initialJson : (initialHtml ?? ""),
    onUpdate: ({ editor: e }) => {
      onChange({ json: e.getJSON() as Record<string, unknown>, html: e.getHTML() });
    },
    editorProps: {
      attributes: {
        class: `${MARKETING_PROSE_CLASS} min-h-[280px] px-4 py-3 focus:outline-none`,
        "aria-label": "Content body",
      },
    },
  });

  // Re-seed when the parent supplies content after mount (the edit page
  // fetches the row asynchronously, so `initialJson` arrives a tick
  // after the editor is created). Guard on emptiness so we never
  // overwrite content the author has already started typing.
  useEffect(() => {
    if (!editor) return;
    if (!editor.isEmpty) return;
    const seed = hasDocContent(initialJson) ? initialJson : initialHtml;
    if (!seed) return;
    editor.commands.setContent(seed);
    // Capture the (HTML-parsed) doc so the first save persists a real
    // bodyJson rather than the empty seed object.
    onChange({ json: editor.getJSON() as Record<string, unknown>, html: editor.getHTML() });
  }, [editor, initialJson, initialHtml, onChange]);

  return (
    <div className="rounded-md border border-gray-300 bg-white focus-within:border-gray-400">
      <Toolbar editor={editor} />
      <EditorContent editor={editor} />
    </div>
  );
}

function Toolbar({ editor }: { editor: Editor | null }) {
  /** Selection + starting href, captured before our dialog takes focus. */
  const [linkDraft, setLinkDraft] = useState<{
    from: number;
    to: number;
    initial: string;
  } | null>(null);

  if (!editor) return null;

  const openLinkDialog = () => {
    const { from, to } = editor.state.selection;
    const previous = editor.getAttributes("link").href as string | undefined;
    setLinkDraft({ from, to, initial: previous ?? "https://" });
  };

  const applyLink = (url: string) => {
    const draft = linkDraft;
    setLinkDraft(null);
    if (!draft) return;
    const chain = editor
      .chain()
      .setTextSelection({ from: draft.from, to: draft.to })
      .extendMarkRange("link");
    if (url === "") chain.unsetLink().run();
    else chain.setLink({ href: url }).run();
    requestAnimationFrame(() => editor.commands.focus());
  };

  return (
    <div className="flex flex-wrap items-center gap-0.5 border-b border-gray-200 bg-gray-50 px-2 py-1.5">
      <Btn
        onClick={() => editor.chain().focus().toggleBold().run()}
        active={editor.isActive("bold")}
        icon={Bold}
        label="Bold"
      />
      <Btn
        onClick={() => editor.chain().focus().toggleItalic().run()}
        active={editor.isActive("italic")}
        icon={Italic}
        label="Italic"
      />
      <Btn
        onClick={() => editor.chain().focus().toggleCode().run()}
        active={editor.isActive("code")}
        icon={Code}
        label="Inline code"
      />
      <Sep />
      <Btn
        onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
        active={editor.isActive("heading", { level: 2 })}
        icon={Heading2}
        label="Heading 2"
      />
      <Btn
        onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
        active={editor.isActive("heading", { level: 3 })}
        icon={Heading3}
        label="Heading 3"
      />
      <Sep />
      <Btn
        onClick={() => editor.chain().focus().toggleBulletList().run()}
        active={editor.isActive("bulletList")}
        icon={List}
        label="Bullet list"
      />
      <Btn
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
        active={editor.isActive("orderedList")}
        icon={ListOrdered}
        label="Numbered list"
      />
      <Btn
        onClick={() => editor.chain().focus().toggleBlockquote().run()}
        active={editor.isActive("blockquote")}
        icon={Quote}
        label="Blockquote"
      />
      <Sep />
      <Btn onClick={openLinkDialog} active={editor.isActive("link")} icon={Link2} label="Link" />
      <PromptDialog
        open={linkDraft !== null}
        title="Link"
        label="URL"
        initialValue={linkDraft?.initial ?? ""}
        placeholder="https://example.com"
        submitLabel="Apply"
        // Empty removes the link — the contract the native prompt had.
        allowEmpty
        onSubmit={applyLink}
        onCancel={() => setLinkDraft(null)}
        testId="content-editor-link-dialog"
      />
    </div>
  );
}

function Btn({
  onClick,
  active,
  icon: Icon,
  label,
}: {
  onClick: () => void;
  active: boolean;
  icon: ComponentType<{ size?: number; strokeWidth?: number }>;
  label: string;
}) {
  return (
    <button
      type="button"
      // Keep the selection alive across the click so the toggle applies
      // to the highlighted range rather than a collapsed cursor.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={`grid h-7 w-7 place-items-center rounded transition-colors ${
        active ? "bg-gray-900 text-white" : "text-gray-600 hover:bg-gray-200 hover:text-gray-900"
      }`}
    >
      <Icon size={14} strokeWidth={2} />
    </button>
  );
}

function Sep() {
  return <span aria-hidden className="mx-1 inline-block h-4 w-px bg-gray-300" />;
}
