"use client";

/**
 * Rich-text formatting toolbar.
 *
 * A Tiptap BubbleMenu that anchors to the current selection inside an
 * editing text or agent-result block. The previous build wired
 * StarterKit + Placeholder + a slash-command extension, but exposed
 * formatting ONLY through markdown shortcuts (`**bold**`, `# Heading`,
 * etc.) — an analyst with no markdown muscle memory had no
 * discoverable way to make text bold or turn a paragraph into a list.
 *
 * This component coexists with `SelectionToolbar` (Moe's
 * Summarize / Expand / Rewrite chip). They sit on opposite sides of the
 * selection — Format above (BubbleMenu's `placement: top`), Moe below
 * (rendered via fixed-position portal at `rect.top - 8` and
 * translated up to clear the line). Keeping them separate keeps each
 * chip's purpose legible: one is formatting, one is "do something with
 * the words". A merged chip would be a denser surface (~14 controls)
 * and would force a single styling pass for two distinct affordances.
 *
 * Selection visibility — `shouldShow` returns true only when the
 * selection is non-empty AND the editor is editable. We also check the
 * range isn't inside a code-block (Tiptap's bubble menu can flicker
 * over code-block nodes; formatting inline marks inside a code-block
 * doesn't apply anyway).
 *
 * Link (2026-09-21) — the URL is asked for in our own PromptDialog,
 * not `window.prompt` (house rule). A real dialog takes focus, which
 * the native modal never did, so two things are handled explicitly:
 * the selection is captured before the dialog opens and restored
 * before the mark is applied, and the parent is told to hold edit
 * mode open while the dialog is up.
 */

import { useState, type ComponentType } from "react";
import { BubbleMenu } from "@tiptap/react/menus";
import type { Editor } from "@tiptap/react";
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Code,
  Link2,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  Quote,
} from "lucide-react";

import { PromptDialog } from "@/components/ui/prompt-dialog";

interface RichTextToolbarProps {
  editor: Editor | null;
  /**
   * Fires true when the link dialog opens and false only once focus is
   * back in the editor. The text block exits edit mode on the editor's
   * blur, and opening a real dialog moves focus out of the editor —
   * the old `window.prompt` never did, because a native modal doesn't
   * move DOM focus inside the page. The parent uses this to hold edit
   * mode open for the life of the dialog.
   */
  onLinkDialogOpenChange?: (open: boolean) => void;
}

/** The selection the link dialog was opened on, plus its current href. */
interface LinkDraft {
  from: number;
  to: number;
  initial: string;
}

export function RichTextToolbar({ editor, onLinkDialogOpenChange }: RichTextToolbarProps) {
  const [linkDraft, setLinkDraft] = useState<LinkDraft | null>(null);

  if (!editor) return null;

  const openLinkDialog = () => {
    const { from, to } = editor.state.selection;
    const previousUrl = editor.getAttributes("link").href as string | undefined;
    // Tell the parent before the dialog mounts and steals focus.
    onLinkDialogOpenChange?.(true);
    setLinkDraft({ from, to, initial: previousUrl ?? "https://" });
  };

  /**
   * Closes the dialog, runs `apply` against the ORIGINAL selection,
   * then hands focus back to the editor before releasing the parent's
   * edit-mode hold — Radix returns focus on close, so the editor has
   * to claim it after that pass.
   */
  const closeLinkDialog = (apply?: (draft: LinkDraft) => void) => {
    const draft = linkDraft;
    setLinkDraft(null);
    if (draft && apply) apply(draft);
    requestAnimationFrame(() => {
      editor.commands.focus();
      onLinkDialogOpenChange?.(false);
    });
  };

  return (
    <>
      <BubbleMenu
        editor={editor}
        options={{ placement: "top", offset: 8 }}
        shouldShow={({ editor: e, from, to }) => {
          if (!e.isEditable) return false;
          if (from === to) return false;
          // Don't show inside code-blocks — inline marks don't apply
          // there and the menu flickers on the block-node boundary.
          if (e.isActive("codeBlock")) return false;
          return true;
        }}
        data-testid="rich-text-toolbar"
        className="nodrag nopan flex items-center gap-0.5 rounded-md border border-paper-parchment bg-paper-white px-1 py-0.5 shadow-elevation-2"
        style={{ fontFamily: '"Inter", sans-serif' }}
      >
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleBold().run()}
          active={editor.isActive("bold")}
          icon={Bold}
          label="Bold"
          testId="rich-text-toolbar-bold"
        />
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleItalic().run()}
          active={editor.isActive("italic")}
          icon={Italic}
          label="Italic"
          testId="rich-text-toolbar-italic"
        />
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleUnderline().run()}
          active={editor.isActive("underline")}
          icon={Underline}
          label="Underline"
          testId="rich-text-toolbar-underline"
        />
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleStrike().run()}
          active={editor.isActive("strike")}
          icon={Strikethrough}
          label="Strikethrough"
          testId="rich-text-toolbar-strike"
        />
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleCode().run()}
          active={editor.isActive("code")}
          icon={Code}
          label="Inline code"
          testId="rich-text-toolbar-code"
        />
        <Separator />
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          active={editor.isActive("heading", { level: 1 })}
          icon={Heading1}
          label="Heading 1"
          testId="rich-text-toolbar-h1"
        />
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          active={editor.isActive("heading", { level: 2 })}
          icon={Heading2}
          label="Heading 2"
          testId="rich-text-toolbar-h2"
        />
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          active={editor.isActive("heading", { level: 3 })}
          icon={Heading3}
          label="Heading 3"
          testId="rich-text-toolbar-h3"
        />
        <Separator />
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          active={editor.isActive("bulletList")}
          icon={List}
          label="Bullet list"
          testId="rich-text-toolbar-bullet"
        />
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          active={editor.isActive("orderedList")}
          icon={ListOrdered}
          label="Numbered list"
          testId="rich-text-toolbar-ordered"
        />
        <ToolbarButton
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          active={editor.isActive("blockquote")}
          icon={Quote}
          label="Blockquote"
          testId="rich-text-toolbar-blockquote"
        />
        <Separator />
        <ToolbarButton
          onClick={openLinkDialog}
          active={editor.isActive("link")}
          icon={Link2}
          label="Link"
          testId="rich-text-toolbar-link"
        />
      </BubbleMenu>

      {/* Rendered as a sibling of the bubble menu, not inside it: the
          menu hides the moment the editor loses focus to the dialog,
          and a dialog inside it would go with it. */}
      <PromptDialog
        open={linkDraft !== null}
        title="Link"
        label="URL"
        initialValue={linkDraft?.initial ?? ""}
        placeholder="https://example.com"
        submitLabel="Apply"
        // Empty means "remove the link" — the same contract the
        // native prompt had at this site.
        allowEmpty
        onSubmit={(url) =>
          closeLinkDialog(({ from, to }) => {
            const chain = editor.chain().setTextSelection({ from, to }).extendMarkRange("link");
            if (url === "") chain.unsetLink().run();
            else chain.setLink({ href: url }).run();
          })
        }
        onCancel={() => closeLinkDialog()}
        testId="rich-text-link-dialog"
      />
    </>
  );
}

interface ToolbarButtonProps {
  onClick: () => void;
  active: boolean;
  icon: ComponentType<{ size?: number; strokeWidth?: number }>;
  label: string;
  testId?: string;
}

function ToolbarButton({ onClick, active, icon: Icon, label, testId }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      // Prevent the editor from losing focus before the click resolves
      // (otherwise the selection collapses, `shouldShow` flips to
      // false, and the menu disappears mid-click without applying the
      // mark). Mirrors the pattern used in SelectionToolbar's Moe
      // buttons.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      title={label}
      data-active={active || undefined}
      data-testid={testId}
      className="grid h-7 w-7 place-items-center rounded text-ink-medium transition-all duration-fast hover:bg-paper-sand hover:text-accent-amber-dark data-[active]:bg-accent-amber/20 data-[active]:text-accent-amber-dark"
    >
      <Icon size={13} strokeWidth={2} />
    </button>
  );
}

function Separator() {
  return (
    <span
      aria-hidden
      className="mx-0.5 inline-block h-4 w-px"
      style={{ background: "var(--color-paper-parchment)" }}
    />
  );
}
