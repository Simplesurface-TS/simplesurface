"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { Minimize2, Maximize2, ArrowUpRight, Table } from "lucide-react";
import { MoeIcon } from "@/components/icons/moe-icon";
import {
  SelectionActionButton,
  SelectionActionDivider,
  SelectionActionToolbar,
} from "@/components/ui/selection-action-toolbar";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useCanvasStore } from "@/lib/canvas-store";
import type { CanvasBlock } from "@simplesurface/shared";

interface PdfSelectionToolbarProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
  fileName: string;
}

function textToCanvasBlock(
  text: string,
  position: { x: number; y: number },
  caption?: string
): CanvasBlock {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    type: "text",
    x: position.x,
    y: position.y,
    width: 400,
    height: Math.max(120, Math.min(400, Math.ceil(text.length / 60) * 24 + 60)),
    data: {
      type: "text",
      content: text,
      ...(caption ? { caption } : {}),
    },
    tags: [],
    locked: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function PdfSelectionToolbar({ containerRef, fileName }: PdfSelectionToolbarProps) {
  const [visible, setVisible] = useState(false);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [selectedText, setSelectedText] = useState("");
  // Sprint 15.5 — page number resolved from the selection's
  // ancestor; used to caption the To-Canvas text block + scope
  // Moe prompts. -1 means "couldn't resolve" (caption omitted).
  const [pageNumber, setPageNumber] = useState<number>(-1);
  const toolbarRef = useRef<HTMLDivElement>(null);

  const openMoeWithContext = useWorkspaceStore((s) => s.openMoeWithContext);

  const handleSelectionChange = useCallback(() => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) {
      setVisible(false);
      return;
    }

    const range = selection.getRangeAt(0);
    if (!containerRef.current?.contains(range.commonAncestorContainer)) {
      setVisible(false);
      return;
    }

    const text = selection.toString().trim();
    if (text.length < 3) {
      setVisible(false);
      return;
    }

    // Sprint 15.5 — walk up from the range's container to the
    // nearest pdf-page-wrapper ([data-testid="pdf-page-wrapper-N"])
    // and parse N off the testid. The wrapper is rendered by
    // PageWithObserver in pdf-viewer.tsx and is the parent of the
    // react-pdf <Page>; both cursor + box-text selections live inside
    // its text-layer subtree.
    const containerNode =
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? (range.commonAncestorContainer as Element)
        : range.commonAncestorContainer.parentElement;
    const pageWrapper = containerNode?.closest('[data-testid^="pdf-page-wrapper-"]') ?? null;
    let resolvedPage = -1;
    if (pageWrapper) {
      const tid = pageWrapper.getAttribute("data-testid") ?? "";
      const match = tid.match(/^pdf-page-wrapper-(\d+)$/);
      if (match) resolvedPage = parseInt(match[1], 10);
    }
    setPageNumber(resolvedPage);

    // Wave 2.2 — viewport-relative coords. The toolbar is rendered
    // with `position: fixed` so coordinates are measured against the
    // browser viewport, NOT the scroll container. That means we drop
    // the container-rect subtraction and the scrollTop addition that
    // the old absolute-positioned version needed; otherwise the
    // toolbar drifts with the document when the user scrolls.
    // Clamp the y-coord so the toolbar doesn't escape the top of the
    // viewport for selections sitting near the top edge.
    const rect = range.getBoundingClientRect();
    setPosition({
      x: rect.left + rect.width / 2,
      y: Math.max(rect.top - 8, 8),
    });
    setSelectedText(text);
    setVisible(true);
  }, [containerRef]);

  useEffect(() => {
    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
    };
  }, [handleSelectionChange]);

  // Wave 2.2 — hide on scroll/resize. The toolbar pins to the
  // selection's viewport coords; if the user scrolls, the selection
  // may move out of view, so dismiss the toolbar (the next selection
  // will re-show it). Mirrors the Notion / Linear / Google Docs
  // selection-toolbar pattern.
  useEffect(() => {
    if (!visible) return;
    const container = containerRef.current;
    const onScroll = () => setVisible(false);
    if (container) {
      container.addEventListener("scroll", onScroll, { passive: true });
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (container) {
        container.removeEventListener("scroll", onScroll);
      }
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [visible, containerRef]);

  useEffect(() => {
    if (!visible) return;
    const hide = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      // Don't dismiss if click landed inside the toolbar itself.
      if (toolbarRef.current && toolbarRef.current.contains(target)) return;
      // Sprint 15.5 — don't dismiss if click landed inside the
      // mode-toolbar (cursor-text / box-text / snapshot picker).
      // Without this, clicking a mode chip would race-dismiss the
      // existing selection toolbar mid-flight (Sprint 15.5 plan
      // stress-test §11). data-testid attribute lookup is a thin
      // coupling but cheaper than threading a ref through a sibling
      // sub-tree.
      if (target instanceof Element) {
        const modeToolbar = target.closest('[data-testid="pdf-mode-toolbar"]');
        if (modeToolbar) return;
      }
      setTimeout(() => setVisible(false), 150);
    };
    document.addEventListener("mousedown", hide);
    return () => document.removeEventListener("mousedown", hide);
  }, [visible]);

  const sendToMoe = useCallback(
    (prefix: string) => {
      if (!selectedText) return;
      const truncated =
        selectedText.length > 500 ? selectedText.slice(0, 500) + "..." : selectedText;
      // The selection gets attached as a prompt excerpt (since it's
      // inline context Moe couldn't fetch via read_pdf without the
      // user re-specifying the page). We still scope to pdf so the
      // chip reads "PDF — filename" and follow-up turns inherit scope.
      const prompt = prefix
        ? `${prefix}:\n\n> ${truncated}\n\n(This excerpt was selected from the PDF "${fileName}".)`
        : `The analyst selected this excerpt from the PDF "${fileName}":\n\n> ${truncated}`;
      openMoeWithContext(
        {
          source: "pdf",
          label: `PDF — ${fileName.length > 24 ? fileName.slice(0, 24) + "…" : fileName}`,
        },
        prompt
      );
      setVisible(false);
    },
    [selectedText, fileName, openMoeWithContext]
  );

  const sendToCanvas = useCallback(() => {
    if (!selectedText) return;
    const blocks = useCanvasStore.getState().blocks;
    const maxY = blocks.reduce((max, b) => Math.max(max, b.y + b.height), 0);
    const caption = pageNumber > 0 ? `Page ${pageNumber} · ${fileName}` : undefined;
    const block = textToCanvasBlock(
      selectedText,
      {
        x: 200,
        y: maxY > 0 ? maxY + 40 : 200,
      },
      caption
    );
    useCanvasStore.getState().addBlock(block);
    setVisible(false);
  }, [selectedText, pageNumber, fileName]);

  if (!visible) return null;

  return (
    <SelectionActionToolbar
      toolbarRef={toolbarRef}
      testId="pdf-selection-toolbar"
      style={{
        left: position.x,
        top: position.y,
        transform: "translate(-50%, -100%)",
      }}
    >
      <SelectionActionButton
        icon={<ArrowUpRight size={12} />}
        label="To Canvas"
        onClick={sendToCanvas}
      />
      <SelectionActionButton
        icon={<Table size={12} className="text-semantic-success" />}
        label="Extract Table (AI)"
        onClick={() =>
          sendToMoe(
            "Extract the following text as a structured data table on the canvas. Identify column headers and data rows. Clean up any formatting artifacts"
          )
        }
      />
      <SelectionActionDivider />
      <SelectionActionButton
        icon={<MoeIcon size={12} className="text-accent-amber" />}
        label="Ask Moe"
        onClick={() => sendToMoe("")}
      />
      <SelectionActionButton
        icon={<Minimize2 size={12} />}
        label="Summarize"
        onClick={() => sendToMoe("Summarize this concisely")}
      />
      <SelectionActionButton
        icon={<Maximize2 size={12} />}
        label="Expand"
        onClick={() => sendToMoe("Expand on this with more detail and data")}
      />
    </SelectionActionToolbar>
  );
}
