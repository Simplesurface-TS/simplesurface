// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetch, apiUploadFile, invalidateWorkspaces } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  apiUploadFile: vi.fn(),
  invalidateWorkspaces: vi.fn(),
}));

vi.mock("./api", () => ({
  apiFetch,
  apiUploadFile,
  ApiUnreachableError: class ApiUnreachableError extends Error {},
}));
vi.mock("./commands-store", () => ({
  useCommandsStore: { getState: () => ({ invalidateWorkspaces }) },
}));

import {
  HomeFilesRejectedError,
  startFromTemplate,
  startWorkspaceFromHome,
  workspaceNameFromPrompt,
} from "./workspace-actions";
import { consumeWorkspaceLaunchIntent } from "./workspace-launch-intent";

const file = (name: string) => new File(["x"], name);

beforeEach(() => {
  apiFetch.mockReset();
  apiUploadFile.mockReset();
  invalidateWorkspaces.mockReset();
  sessionStorage.clear();
  apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/workspaces" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { name: string };
      return { id: "ws-new", name: body.name };
    }
    throw new Error(`unexpected ${path}`);
  });
});

describe("startWorkspaceFromHome (send always creates a new workspace)", () => {
  it("creates a workspace named from the message and opens Moe there with it", async () => {
    const res = await startWorkspaceFromHome("  Coffee prices by origin, monthly  ", []);
    expect(apiFetch).toHaveBeenCalledWith("/workspaces", {
      method: "POST",
      body: JSON.stringify({ name: "Coffee prices by origin, monthly", description: null }),
    });
    expect(invalidateWorkspaces).toHaveBeenCalled();
    expect(res).toEqual({
      href: "/workspace/ws-new",
      workspaceId: "ws-new",
      uploaded: 0,
      failed: [],
    });
    expect(consumeWorkspaceLaunchIntent("ws-new")).toEqual({
      kind: "moe-auto-run",
      prompt: "Coffee prices by origin, monthly",
      activeDocumentId: null,
    });
  });

  it("uploads attachments into the new workspace and hands Moe the files it can read", async () => {
    apiUploadFile
      .mockResolvedValueOnce({ id: "d1", title: "Supplier terms", format: "pdf" })
      .mockResolvedValueOnce({ id: "d2", title: "chart", format: "image" });
    await startWorkspaceFromHome("Summarise these terms", [
      file("Supplier terms.pdf"),
      file("chart.png"),
    ]);
    expect(apiUploadFile).toHaveBeenCalledTimes(2);
    expect(apiUploadFile.mock.calls[0]![0]).toBe("ws-new");
    expect(consumeWorkspaceLaunchIntent("ws-new")).toEqual({
      kind: "moe-auto-run",
      prompt: "Summarise these terms",
      activeDocumentId: "d1",
      files: [{ documentId: "d1", name: "Supplier terms.pdf" }],
    });
  });

  it("files without a message: a workspace named after the first file, opened on it", async () => {
    apiUploadFile.mockResolvedValueOnce({ id: "d1", title: "Deck", format: "pptx" });
    await startWorkspaceFromHome("", [file("Deck.pptx")]);
    expect(JSON.parse(String(apiFetch.mock.calls[0]![1].body)).name).toBe("Deck");
    expect(consumeWorkspaceLaunchIntent("ws-new")).toEqual({
      kind: "upload",
      activeDocumentId: "d1",
      format: "pptx",
    });
  });

  it("checks every file before creating anything: a wrong kind or an oversized file creates nothing", async () => {
    const big = new File(["x"], "budget.xlsx");
    Object.defineProperty(big, "size", { value: 51 * 1024 * 1024 });
    const err = await startWorkspaceFromHome("Read these", [file("a.zip"), big]).catch((e) => e);
    expect(err).toBeInstanceOf(HomeFilesRejectedError);
    expect(err.problems).toEqual([
      expect.stringContaining("a.zip isn't a file Moe can read"),
      "budget.xlsx is 51 MB. Files can be up to 30 MB.",
    ]);
    expect(apiFetch).not.toHaveBeenCalled();
    expect(apiUploadFile).not.toHaveBeenCalled();
  });

  it("retries a passing upload failure once, in the same workspace", async () => {
    apiUploadFile
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ id: "d1", title: "a", format: "pdf" });
    const res = await startWorkspaceFromHome("Read this", [file("a.pdf")]);
    expect(apiUploadFile).toHaveBeenCalledTimes(2);
    expect(apiUploadFile.mock.calls.map((c) => c[0])).toEqual(["ws-new", "ws-new"]);
    expect(apiFetch).toHaveBeenCalledTimes(1); // one workspace, never a second
    expect(res).toMatchObject({ uploaded: 1, failed: [] });
  });

  it("keeps going after a failed file, pairs each document with its own file, and names the failures plainly", async () => {
    apiUploadFile.mockImplementation(async (_ws: string, f: File) => {
      if (f.name === "b.pdf") throw new Error("file_exceeds_upload_limit");
      if (f.name === "c.csv") throw new TypeError("Failed to fetch");
      return { id: `doc-${f.name}`, title: f.name.replace(/\..*$/, ""), format: "pdf" };
    });
    const res = await startWorkspaceFromHome("Read these", [
      file("a.pdf"),
      file("b.pdf"),
      file("c.csv"),
      file("d.pdf"),
    ]);
    expect(res.uploaded).toBe(2);
    expect(res.failed).toEqual([
      { name: "b.pdf", problem: "b.pdf is too big. Files can be up to 30 MB." },
      { name: "c.csv", problem: "Couldn't upload c.csv. Check your connection and try again." },
    ]);
    // b.pdf (size) is not retried; c.csv (network) is retried once.
    expect(apiUploadFile).toHaveBeenCalledTimes(5);
    expect(consumeWorkspaceLaunchIntent("ws-new")).toMatchObject({
      kind: "moe-auto-run",
      files: [
        { documentId: "doc-a.pdf", name: "a.pdf" },
        { documentId: "doc-d.pdf", name: "d.pdf" },
      ],
    });
  });

  it("every upload failing still opens the one workspace with the message (no empty orphan, no second try)", async () => {
    apiUploadFile.mockRejectedValue(new Error("HTTP 500"));
    const res = await startWorkspaceFromHome("Read this", [file("a.pdf")]);
    expect(res).toEqual({
      href: "/workspace/ws-new",
      workspaceId: "ws-new",
      uploaded: 0,
      failed: [{ name: "a.pdf", problem: "a.pdf didn't upload. Try it again from the workspace." }],
    });
    expect(consumeWorkspaceLaunchIntent("ws-new")).toEqual({
      kind: "moe-auto-run",
      prompt: "Read this",
      activeDocumentId: null,
    });
  });

  it("a failed workspace create is plain words, not a status code", async () => {
    apiFetch.mockRejectedValueOnce(new Error("HTTP 500"));
    await expect(startWorkspaceFromHome("Hello there", [])).rejects.toThrow(
      "Couldn't create the workspace. Try again."
    );
  });

  it("refuses an empty send without creating anything", async () => {
    await expect(startWorkspaceFromHome("   ", [])).rejects.toThrow();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe("startFromTemplate", () => {
  it("instantiates the template and opens it with the template intent", async () => {
    apiFetch.mockResolvedValueOnce({
      workspace: { id: "ws-t" },
      activeDocumentId: "doc-1",
      hasDocuments: true,
    });
    expect(await startFromTemplate("tpl-1")).toBe("/workspace/ws-t");
    expect(apiFetch).toHaveBeenCalledWith("/workspace-templates/tpl-1/instantiate", {
      method: "POST",
    });
    expect(consumeWorkspaceLaunchIntent("ws-t")).toEqual({
      kind: "template",
      activeDocumentId: "doc-1",
      hasDocuments: true,
    });
  });
});

describe("workspaceNameFromPrompt", () => {
  it("takes the first eight words", () => {
    expect(workspaceNameFromPrompt("one two three four five six seven eight nine")).toBe(
      "one two three four five six seven eight"
    );
  });
});

describe("startWorkspaceFromHome reusing a workspace a send never reached (review S-1)", () => {
  it("same question: no new workspace, no rename; the question goes there", async () => {
    const res = await startWorkspaceFromHome("Coffee prices", [], {
      workspaceId: "ws-old",
      prompt: "Coffee prices",
    });
    expect(res.workspaceId).toBe("ws-old");
    expect(apiFetch).not.toHaveBeenCalled();
    expect(consumeWorkspaceLaunchIntent("ws-old")).toMatchObject({
      kind: "moe-auto-run",
      prompt: "Coffee prices",
    });
  });

  it("a workspace that has gone (404) means a new one", async () => {
    apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/workspaces/ws-old")
        throw Object.assign(new Error("HTTP 404"), { status: 404 });
      if (path === "/workspaces" && init?.method === "POST") return { id: "ws-new" };
      throw new Error(path);
    });
    const res = await startWorkspaceFromHome("Tea prices", [], {
      workspaceId: "ws-old",
      prompt: "Coffee prices",
    });
    expect(res.workspaceId).toBe("ws-new");
  });
});
