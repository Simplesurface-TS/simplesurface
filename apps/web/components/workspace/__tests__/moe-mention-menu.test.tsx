// @vitest-environment jsdom

/**
 * MoeMentionMenu — composer drawer.
 *
 * Model governance (2026-08-13 CEO ruling) — Moe's model is admin-set, not
 * user-chosen, so this menu no longer carries a Models group (deleted, not
 * re-flagged — it previously lived behind a dark `MODEL_CONTROLS_ENABLED`
 * const). Agent switching lives in the Moe ribbon, so this menu
 * deliberately does not duplicate agent rows either. What's left:
 * @-Documents and direct connector Tools.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const useConnectorsMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/moe-studio/use-connectors", () => ({ useConnectors: useConnectorsMock }));

import { MoeMentionMenu } from "../moe-mention-menu";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { registerPartsReader } from "../simpledoc/open-parts";
import type { ConnectorSummary, DocumentFormat } from "@simplesurface/shared";

function makeConnector(partial: Partial<ConnectorSummary> & { id: string; name: string }) {
  return {
    description: "",
    method: "GET",
    urlTemplate: "https://example.com",
    headersTemplate: {},
    bodyTemplate: null,
    authType: "none",
    authConfig: null,
    hasSecret: false,
    inputSchema: [],
    outputMapping: { type: "raw_text" },
    sendsDataExternallyAck: true,
    enabled: true,
    createdAt: "2026-06-08T00:00:00Z",
    updatedAt: "2026-06-08T00:00:00Z",
    ...partial,
  } as ConnectorSummary;
}

function setConnectors(connectors: ConnectorSummary[]) {
  useConnectorsMock.mockReturnValue({
    connectors,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    createConnector: vi.fn(),
    updateConnector: vi.fn(),
    removeConnector: vi.fn(),
    testConnector: vi.fn(),
  });
}

beforeEach(() => {
  useConnectorsMock.mockReset();
  setConnectors([]);
  // Empty doc store by default so the existing tool tests see no
  // Documents group. Individual @-Documents tests seed it below.
  useDocumentStore.setState({ docsById: {}, activeDocumentId: null });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderMenu(overrides?: {
  onPickConnector?: (c: ConnectorSummary) => void;
  onPickDocument?: (doc: { id: string; title: string }) => void;
  answers?: string[];
  onPickPhrase?: (phrase: string) => void;
  onClose?: (reason: "escape" | "outside" | "pick") => void;
}) {
  return render(
    <MoeMentionMenu
      workspaceId="ws-1"
      onPickConnector={overrides?.onPickConnector ?? (() => {})}
      onPickDocument={overrides?.onPickDocument ?? (() => {})}
      answers={overrides?.answers ?? []}
      onPickPhrase={overrides?.onPickPhrase ?? (() => {})}
      onClose={overrides?.onClose ?? (() => {})}
    />
  );
}

/** Seed the document store with minimal DocState-shaped rows. */
function setDocs(
  docs: Array<{
    id: string;
    title: string;
    format?: DocumentFormat;
    mimeType?: string;
    fileId?: string | null;
  }>,
  activeDocumentId: string | null = null
) {
  const docsById: Record<string, unknown> = {};
  for (const d of docs) {
    docsById[d.id] = {
      id: d.id,
      title: d.title,
      format: d.format ?? "docx",
      mimeType: d.mimeType ?? "",
      fileId: d.fileId ?? null,
    };
  }
  useDocumentStore.setState({ docsById: docsById as never, activeDocumentId });
}

describe("MoeMentionMenu", () => {
  it("carries no Models group — model choice is admin-set, not user-chosen", () => {
    renderMenu();

    expect(screen.queryByTestId("moe-mention-menu-group-Models")).toBeNull();
    expect(screen.queryByText("Auto")).toBeNull();
    expect(screen.queryByText("Claude Sonnet 4.6")).toBeNull();
    expect(screen.queryByText("GPT-4o")).toBeNull();
  });

  it("does not duplicate agent switching (that lives in the ribbon)", () => {
    renderMenu();
    expect(screen.queryByText("Deal Screener")).toBeNull();
    expect(screen.queryByText("Moe")).toBeNull();
  });

  it("uses container-responsive width classes for narrow Moe panels", () => {
    renderMenu();
    const menu = screen.getByTestId("moe-mention-menu");
    expect(menu.className).toContain("w-full");
    expect(menu.className).toContain("max-w-[480px]");
    expect(menu.className).toContain("min-w-0");
  });

  it("selecting a connector calls onPickConnector", () => {
    const connector = makeConnector({ id: "c1", name: "CRM Lookup" });
    setConnectors([connector]);
    const onPickConnector = vi.fn();
    renderMenu({ onPickConnector });

    fireEvent.click(screen.getByText("CRM Lookup").closest("button")!);
    expect(onPickConnector).toHaveBeenCalledWith(connector);
  });

  // @-Documents group (PR D).
  it("lists the workspace documents and pins the active tab first", () => {
    setDocs(
      [
        { id: "d1", title: "Beta Memo" },
        { id: "d2", title: "Alpha Deck" },
      ],
      "d1"
    );
    renderMenu();
    expect(screen.getByTestId("moe-mention-menu-group-Files")).toBeTruthy();
    expect(screen.getByText("Beta Memo")).toBeTruthy();
    expect(screen.getByText("Alpha Deck")).toBeTruthy();
    // The active doc is labelled and sorts to the top of the group.
    expect(screen.getByText("Currently open")).toBeTruthy();
    const group = screen.getByTestId("moe-mention-menu-group-Files");
    const rows = group.querySelectorAll('[data-testid="moe-mention-menu-row"]');
    expect(rows[0]?.textContent).toContain("Beta Memo");
  });

  it("selecting a document calls onPickDocument with its id + title", () => {
    setDocs([{ id: "d2", title: "Alpha Deck", format: "docx", fileId: "f2" }], null);
    const onPickDocument = vi.fn();
    renderMenu({ onPickDocument });

    fireEvent.click(screen.getByText("Alpha Deck").closest("button")!);
    expect(onPickDocument).toHaveBeenCalledWith({ id: "d2", title: "Alpha Deck" });
  });

  // Wave 1 — every file Moe has a reader for is listed (shared fileKind), not just docx + pdf.
  it("lists every readable format, including simple.docs, slides, sheets and text files", () => {
    setDocs([
      { id: "a", title: "Model.xlsx", format: "xlsx" },
      { id: "b", title: "Plan.pptx", format: "pptx" },
      { id: "c", title: "Notes", format: "simpledoc" },
      { id: "d", title: "rows.csv", format: "other", mimeType: "text/csv" },
      { id: "e", title: "export.json", format: "other", mimeType: "application/json" },
      { id: "f", title: "readme.md", format: "other", mimeType: "" },
      { id: "g", title: "10-K Filing", format: "pdf", fileId: null },
      { id: "h", title: "Memo.docx", format: "docx" },
    ]);
    renderMenu();
    for (const title of [
      "Model.xlsx",
      "Plan.pptx",
      "Notes",
      "rows.csv",
      "export.json",
      "readme.md",
      "10-K Filing",
      "Memo.docx",
    ]) {
      expect(screen.getByText(title)).toBeTruthy();
    }
  });

  it("omits files Moe can't read (images, archives)", () => {
    setDocs([
      { id: "i", title: "Chart.png", format: "image", mimeType: "image/png" },
      { id: "j", title: "bundle.zip", format: "other", mimeType: "application/zip" },
      { id: "k", title: "Memo.docx", format: "docx" },
    ]);
    renderMenu();
    expect(screen.queryByText("Chart.png")).toBeNull();
    expect(screen.queryByText("bundle.zip")).toBeNull();
    expect(screen.getByText("Memo.docx")).toBeTruthy();
  });

  it("shows no Files group when the workspace has no readable documents", () => {
    setDocs([{ id: "d8", title: "Chart.png", format: "image", mimeType: "image/png" }]);
    renderMenu();
    expect(screen.queryByTestId("moe-mention-menu-group-Files")).toBeNull();
  });

  it("type-to-filter narrows across tool rows", () => {
    setConnectors([makeConnector({ id: "c1", name: "CRM Lookup" })]);
    renderMenu();

    fireEvent.change(screen.getByTestId("moe-mention-menu-input"), { target: { value: "crm" } });

    expect(screen.getByText("CRM Lookup")).toBeTruthy();
    expect(screen.queryByTestId("moe-mention-menu-group-Models")).toBeNull();
  });

  it("ArrowDown + Enter selects the next row", () => {
    const connector = makeConnector({ id: "c1", name: "CRM Lookup" });
    setConnectors([connector]);
    const onPickConnector = vi.fn();
    renderMenu({ onPickConnector });
    const menu = screen.getByTestId("moe-mention-menu");

    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.keyDown(menu, { key: "Enter" });

    expect(onPickConnector).toHaveBeenCalledWith(connector);
  });

  it("tells the parent why it closed — a pick, Escape, or a click outside", () => {
    const connector = makeConnector({ id: "c1", name: "CRM Lookup" });
    setConnectors([connector]);
    setDocs([{ id: "d2", title: "Alpha Deck", format: "docx", fileId: "f2" }], null);

    const picked = vi.fn();
    const first = renderMenu({ onClose: picked });
    fireEvent.click(screen.getByText("Alpha Deck").closest("button")!);
    expect(picked).toHaveBeenCalledExactlyOnceWith("pick");
    first.unmount();

    const enter = vi.fn();
    const second = renderMenu({ onClose: enter });
    fireEvent.keyDown(screen.getByTestId("moe-mention-menu-input"), { key: "Enter" });
    expect(enter).toHaveBeenCalledExactlyOnceWith("pick");
    second.unmount();

    const escape = vi.fn();
    const third = renderMenu({ onClose: escape });
    fireEvent.keyDown(screen.getByTestId("moe-mention-menu-input"), { key: "Escape" });
    expect(escape).toHaveBeenCalledExactlyOnceWith("escape");
    third.unmount();

    const outside = vi.fn();
    renderMenu({ onClose: outside });
    fireEvent.mouseDown(document.body);
    expect(outside).toHaveBeenCalledExactlyOnceWith("outside");
  });

  it("renders the empty state for a search miss", () => {
    renderMenu();

    fireEvent.change(screen.getByTestId("moe-mention-menu-input"), { target: { value: "zzzz" } });

    expect(screen.getByTestId("moe-mention-menu-empty")).toBeTruthy();
  });
});

describe("MoeMentionMenu — Answers and Simpledoc parts", () => {
  it("lists this chat's answers and inserts a plain phrase", () => {
    const onPickPhrase = vi.fn();
    renderMenu({ answers: ["Market size and growth", "Pricing"], onPickPhrase });
    expect(screen.getByTestId("moe-mention-menu-group-Answers")).toBeTruthy();
    fireEvent.click(screen.getByText("Pricing").closest("button")!);
    expect(onPickPhrase).toHaveBeenCalledWith('the answer "Pricing"');
  });

  it("shows no Answers group when the chat has none, and no parts without an open simpledoc", () => {
    renderMenu();
    expect(screen.queryByTestId("moe-mention-menu-group-Answers")).toBeNull();
    expect(screen.queryByTestId("moe-mention-menu-group-Simpledoc parts")).toBeNull();
  });

  it("lists the headings of the open simpledoc only", () => {
    setDocs([{ id: "sd", title: "Plan", format: "simpledoc" }], "sd");
    useWorkspaceStore.setState({ docPanelOpen: true });
    const off = registerPartsReader("sd", () => ["Pricing", "Risks"]);
    const registerOther = registerPartsReader("other", () => ["Hidden"]);
    const onPickPhrase = vi.fn();
    renderMenu({ onPickPhrase });
    expect(screen.getByTestId("moe-mention-menu-group-Simpledoc parts")).toBeTruthy();
    expect(screen.queryByText("Hidden")).toBeNull();
    fireEvent.click(screen.getByText("Risks").closest("button")!);
    expect(onPickPhrase).toHaveBeenCalledWith('the simpledoc part "Risks"');
    off();
    registerOther();
    useWorkspaceStore.setState({ docPanelOpen: false });
  });
});
