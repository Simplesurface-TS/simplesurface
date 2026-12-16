"use client";

import { useEffect, useRef, useState } from "react";
import { BubbleMenu } from "@tiptap/react/menus";
import type { Editor } from "@tiptap/react";
import { useEditorState } from "@tiptap/react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowUpRight,
  Bold,
  Code,
  Highlighter,
  Italic,
  Link2,
  Strikethrough,
  Underline as UnderlineIcon,
} from "lucide-react";
import { askMoeAboutSelection } from "./ask-moe";

/**
 * Selection toolbar — adapted from canvas/selection-toolbar.tsx.
 * Bold / italic / underline / strike / code, link, highlight,
 * text-align, "turn into" (paragraph / headings / quote / list), and Ask Moe (the selection goes into Moe's
 * composer as a quote, with its blocks: ./ask-moe.ts).
 */
export function SimpleDocBubbleMenu({
  editor,
  documentId,
}: {
  editor: Editor;
  documentId: string;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  const linkInputRef = useRef<HTMLInputElement>(null);

  // Focus the link field when it opens (autoFocus is banned by the
  // a11y ruleset — a ref + effect is the sanctioned pattern).
  useEffect(() => {
    if (linkOpen) linkInputRef.current?.focus();
  }, [linkOpen]);

  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      strike: e.isActive("strike"),
      code: e.isActive("code"),
      link: e.isActive("link"),
      highlight: e.isActive("highlight"),
      alignLeft: e.isActive({ textAlign: "left" }),
      alignCenter: e.isActive({ textAlign: "center" }),
      alignRight: e.isActive({ textAlign: "right" }),
      heading1: e.isActive("heading", { level: 1 }),
      heading2: e.isActive("heading", { level: 2 }),
      heading3: e.isActive("heading", { level: 3 }),
      quote: e.isActive("blockquote"),
      bulletList: e.isActive("bulletList"),
    }),
  });

  const applyLink = () => {
    const url = linkValue.trim();
    if (!url) {
      editor.chain().focus().unsetLink().run();
    } else {
      const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    }
    setLinkOpen(false);
    setLinkValue("");
  };

  return (
    <BubbleMenu
      editor={editor}
      options={{ placement: "top", offset: 8 }}
      shouldShow={({ editor: e, from, to }) =>
        !e.isActive("codeBlock") && from !== to && !e.state.selection.empty
      }
    >
      <div className="flex items-center gap-0.5 rounded-lg border border-paper-parchment bg-paper-white p-1 shadow-elevation-2">
        {linkOpen ? (
          <form
            className="flex items-center gap-1 px-1"
            onSubmit={(e) => {
              e.preventDefault();
              applyLink();
            }}
          >
            <input
              ref={linkInputRef}
              value={linkValue}
              onChange={(e) => setLinkValue(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setLinkOpen(false)}
              placeholder="Paste a link…"
              className="w-44 rounded border border-paper-parchment bg-paper-white px-1.5 py-0.5 text-[12px] text-ink-dark outline-none focus:border-accent-amber"
            />
            <button
              type="submit"
              className="rounded px-1.5 py-0.5 text-[12px] text-accent-amber-dark"
            >
              Apply
            </button>
          </form>
        ) : (
          <>
            <TurnInto editor={editor} state={s} />
            <Divider />
            <Btn
              active={s.bold}
              label="Bold"
              onClick={() => editor.chain().focus().toggleBold().run()}
            >
              <Bold size={14} />
            </Btn>
            <Btn
              active={s.italic}
              label="Italic"
              onClick={() => editor.chain().focus().toggleItalic().run()}
            >
              <Italic size={14} />
            </Btn>
            <Btn
              active={s.underline}
              label="Underline"
              onClick={() => editor.chain().focus().toggleUnderline().run()}
            >
              <UnderlineIcon size={14} />
            </Btn>
            <Btn
              active={s.strike}
              label="Strikethrough"
              onClick={() => editor.chain().focus().toggleStrike().run()}
            >
              <Strikethrough size={14} />
            </Btn>
            <Btn
              active={s.code}
              label="Code"
              onClick={() => editor.chain().focus().toggleCode().run()}
            >
              <Code size={14} />
            </Btn>
            <Btn
              active={s.highlight}
              label="Highlight"
              onClick={() => editor.chain().focus().toggleHighlight().run()}
            >
              <Highlighter size={14} />
            </Btn>
            <Btn
              active={s.link}
              label="Link"
              onClick={() => {
                setLinkValue(editor.getAttributes("link").href ?? "");
                setLinkOpen(true);
              }}
            >
              <Link2 size={14} />
            </Btn>
            <Divider />
            <button
              type="button"
              data-testid="simpledoc-ask-moe"
              onClick={() => askMoeAboutSelection(editor, documentId)}
              className="flex h-6 items-center gap-1 rounded px-1.5 text-[12px] text-ink-medium transition-colors hover:bg-paper-sand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
            >
              <ArrowUpRight size={13} />
              Ask Moe
            </button>
            <Divider />
            <Btn
              active={s.alignLeft}
              label="Align left"
              onClick={() => editor.chain().focus().setTextAlign("left").run()}
            >
              <AlignLeft size={14} />
            </Btn>
            <Btn
              active={s.alignCenter}
              label="Align center"
              onClick={() => editor.chain().focus().setTextAlign("center").run()}
            >
              <AlignCenter size={14} />
            </Btn>
            <Btn
              active={s.alignRight}
              label="Align right"
              onClick={() => editor.chain().focus().setTextAlign("right").run()}
            >
              <AlignRight size={14} />
            </Btn>
          </>
        )}
      </div>
    </BubbleMenu>
  );
}

function Divider() {
  return <span className="mx-0.5 h-4 w-px bg-paper-parchment" />;
}

function Btn({
  active,
  label,
  onClick,
  children,
}: {
  active?: boolean;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`flex h-6 w-6 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 ${
        active ? "bg-accent-amber/20 text-accent-amber-dark" : "text-ink-medium hover:bg-paper-sand"
      }`}
    >
      {children}
    </button>
  );
}

function TurnInto({
  editor,
  state,
}: {
  editor: Editor;
  state: {
    heading1: boolean;
    heading2: boolean;
    heading3: boolean;
    quote: boolean;
    bulletList: boolean;
  };
}) {
  const current = state.heading1
    ? "H1"
    : state.heading2
      ? "H2"
      : state.heading3
        ? "H3"
        : state.quote
          ? "Quote"
          : state.bulletList
            ? "List"
            : "Text";
  return (
    <select
      aria-label="Turn into"
      value={current}
      onChange={(e) => {
        const v = e.target.value;
        const chain = editor.chain().focus();
        if (v === "Text") chain.setParagraph().run();
        else if (v === "H1") chain.toggleHeading({ level: 1 }).run();
        else if (v === "H2") chain.toggleHeading({ level: 2 }).run();
        else if (v === "H3") chain.toggleHeading({ level: 3 }).run();
        else if (v === "Quote") chain.toggleBlockquote().run();
        else if (v === "List") chain.toggleBulletList().run();
      }}
      className="h-6 rounded bg-transparent px-1 text-[12px] text-ink-dark outline-none hover:bg-paper-sand"
    >
      <option>Text</option>
      <option>H1</option>
      <option>H2</option>
      <option>H3</option>
      <option>Quote</option>
      <option>List</option>
    </select>
  );
}
