"use client";

import { useState } from "react";
import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import {
  Bold,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Redo2,
  Table2,
  Undo2,
} from "lucide-react";

import { PromptDialog } from "@/components/ui/prompt-dialog";
import { HELP_SLUGS, HelpLink } from "@/components/help/help-link";
import { SimpledocDownload } from "./simpledoc-download";

/** What the toolbar reads from the editor. Null until there is a live editor. */
function toolbarState(e: Editor | null) {
  return e && !e.isDestroyed
    ? {
        canUndo: e.can().undo(),
        canRedo: e.can().redo(),
        bold: e.isActive("bold"),
        italic: e.isActive("italic"),
        bullet: e.isActive("bulletList"),
        ordered: e.isActive("orderedList"),
        link: e.isActive("link"),
        block: e.isActive("heading", { level: 1 })
          ? "h1"
          : e.isActive("heading", { level: 2 })
            ? "h2"
            : e.isActive("heading", { level: 3 })
              ? "h3"
              : e.isActive("heading", { level: 4 })
                ? "h4"
                : "p",
      }
    : null;
}

/**
 * Slim sticky toolbar at the top of the editor: undo/redo, a headings
 * dropdown, list toggles, link, image, table; at its end Download (PDF or Word) and help. Undo/redo go through
 * Tiptap commands — the Collaboration extension owns the history stack.
 *
 * Release #73 — the "Create slides" button that sat on the right is gone: Moe offers files in the chat.
 */
export function SimpleDocToolbar({
  editor,
  onImageRequest,
  disabled,
  documentId,
}: {
  editor: Editor | null;
  onImageRequest: () => void;
  disabled: boolean;
  /** The simpledoc: its Download (PDF or Word) sits at the bar's end, for anyone who can open it. */
  documentId?: string;
}) {
  /**
   * The selection the link dialog was opened on, plus the href it
   * started with. Our own dialog takes focus (the retired
   * `window.prompt` did not), so the range has to be captured before
   * it opens and restored before the mark is applied — otherwise the
   * link lands on whatever the selection collapsed to.
   */
  const [linkDraft, setLinkDraft] = useState<{
    from: number;
    to: number;
    initial: string;
  } | null>(null);

  const live = useEditorState({ editor, selector: ({ editor: e }) => toolbarState(e) });
  // The subscription only wakes on a transaction, so an editor made while nothing is happening would leave `live`
  // null until the first edit. Read it directly then.
  const s = live ?? toolbarState(editor);

  // The bar's own height while the editor starts, so the page does not jump when the tools arrive.
  if (!editor || !s) {
    return <div className="h-9 shrink-0 border-b border-paper-parchment bg-paper-white" />;
  }

  const setBlock = (v: string) => {
    const c = editor.chain().focus();
    if (v === "p") c.setParagraph().run();
    else c.setHeading({ level: Number(v.slice(1)) as 1 | 2 | 3 | 4 }).run();
  };

  const openLinkDialog = () => {
    const { from, to } = editor.state.selection;
    setLinkDraft({ from, to, initial: (editor.getAttributes("link").href as string) ?? "" });
  };

  /** Cancel is a no-op on the document — same as the old prompt's null. */
  const applyLink = (url: string) => {
    const draft = linkDraft;
    setLinkDraft(null);
    if (!draft) return;
    const chain = editor.chain().setTextSelection({ from: draft.from, to: draft.to });
    if (url === "") {
      // Empty removes the link, exactly as before.
      chain.unsetLink().run();
    } else {
      const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      chain.extendMarkRange("link").setLink({ href }).run();
    }
    // Radix hands focus back to the Link button on close; take it back
    // for the editor once that pass has run.
    requestAnimationFrame(() => editor.commands.focus());
  };

  return (
    <div
      className="flex h-9 shrink-0 items-center border-b border-paper-parchment bg-paper-white px-3"
      data-testid="simpledoc-toolbar"
    >
      <div
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
        data-testid="simpledoc-toolbar-tools"
        aria-hidden={disabled}
      >
        <TBtn
          label="Undo"
          disabled={disabled || !s.canUndo}
          onClick={() => editor.chain().focus().undo().run()}
        >
          <Undo2 size={14} />
        </TBtn>
        <TBtn
          label="Redo"
          disabled={disabled || !s.canRedo}
          onClick={() => editor.chain().focus().redo().run()}
        >
          <Redo2 size={14} />
        </TBtn>
        <Sep />
        <select
          aria-label="Text style"
          disabled={disabled}
          value={s.block}
          onChange={(e) => setBlock(e.target.value)}
          className="h-6 rounded bg-transparent px-1 text-[12px] text-ink-dark outline-none hover:bg-paper-sand disabled:opacity-50"
        >
          <option value="p">Paragraph</option>
          <option value="h1">Heading 1</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
          <option value="h4">Heading 4</option>
        </select>
        <Sep />
        <TBtn
          label="Bold"
          active={s.bold}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold size={14} />
        </TBtn>
        <TBtn
          label="Italic"
          active={s.italic}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic size={14} />
        </TBtn>
        <TBtn
          label="Bulleted list"
          active={s.bullet}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List size={14} />
        </TBtn>
        <TBtn
          label="Numbered list"
          active={s.ordered}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered size={14} />
        </TBtn>
        <TBtn label="Link" active={s.link} disabled={disabled} onClick={openLinkDialog}>
          <Link2 size={14} />
        </TBtn>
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
          testId="simpledoc-link-dialog"
        />
        <TBtn label="Image" disabled={disabled} onClick={onImageRequest}>
          <ImageIcon size={14} />
        </TBtn>
        <TBtn
          label="Table"
          disabled={disabled}
          onClick={() =>
            editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          }
        >
          <Table2 size={14} />
        </TBtn>
      </div>
      {documentId ? <SimpledocDownload documentId={documentId} /> : null}
      {/* Comms: what the simpledoc is and how to work in it, in a new tab. */}
      <HelpLink slug={HELP_SLUGS.simpledoc} topic="The simpledoc" className="ml-1" />
    </div>
  );
}

function Sep() {
  return <span className="mx-1 h-4 w-px bg-paper-parchment" />;
}

function TBtn({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-6 w-6 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 disabled:opacity-40 ${
        active ? "bg-accent-amber/20 text-accent-amber-dark" : "text-ink-medium hover:bg-paper-sand"
      }`}
    >
      {children}
    </button>
  );
}
