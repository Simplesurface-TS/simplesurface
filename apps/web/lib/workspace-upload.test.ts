// @vitest-environment jsdom

/**
 * Review S-5 — files dropped while an upload is still going (on the empty panel or the sidebar, which share this
 * path) wait their turn and are named in a toast; they were silently ignored on the panel.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const toastMock = vi.hoisted(() => vi.fn());
vi.mock("@simplesurface/ui", () => ({ toast: toastMock }));

import { UPLOAD_COPY, uploadFilesToWorkspace } from "./workspace-upload";
import { useDocumentStore } from "./document-store";
import { useWorkspaceStore } from "./workspace-store";

const order: string[] = [];
let release: Record<string, () => void> = {};

beforeEach(() => {
  toastMock.mockReset();
  order.length = 0;
  release = {};
  useDocumentStore.setState({
    workspaceId: "w1",
    uploadFile: vi.fn(
      (file: File) =>
        new Promise<string>((resolve) => {
          order.push(`start ${file.name}`);
          release[file.name] = () => {
            order.push(`end ${file.name}`);
            resolve(`id-${file.name}`);
          };
        })
    ),
    openCreatedDocument: vi.fn(async () => true),
  } as never);
  useWorkspaceStore.setState({ setDocPanelOpen: vi.fn() } as never);
});

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("uploadFilesToWorkspace — one queue", () => {
  it("a second drop during an upload waits its turn, and a toast names its files", async () => {
    const first = uploadFilesToWorkspace([new File(["a"], "a.pdf")]);
    await tick();
    const second = uploadFilesToWorkspace([new File(["b"], "b.pdf"), new File(["c"], "c.csv")]);
    expect(toastMock).toHaveBeenCalledWith(UPLOAD_COPY.queued(["b.pdf", "c.csv"]));
    await tick();
    expect(order).toEqual(["start a.pdf"]);
    release["a.pdf"]!();
    await first;
    await tick();
    expect(order).toEqual(["start a.pdf", "end a.pdf", "start b.pdf"]);
    release["b.pdf"]!();
    await tick();
    release["c.csv"]!();
    await second;
    expect(order).toEqual([
      "start a.pdf",
      "end a.pdf",
      "start b.pdf",
      "end b.pdf",
      "start c.csv",
      "end c.csv",
    ]);
    expect(toastMock).toHaveBeenCalledWith(UPLOAD_COPY.uploadedMany(2));
  });

  it("with nothing running there is no queue toast", async () => {
    const done = uploadFilesToWorkspace([new File(["a"], "a.pdf")]);
    await tick();
    release["a.pdf"]!();
    await done;
    expect(toastMock).not.toHaveBeenCalledWith(expect.stringContaining("will upload"));
  });

  it("a file of a kind we can't take is named at once and never queued", async () => {
    await uploadFilesToWorkspace([new File(["z"], "archive.zip")]);
    expect(toastMock).toHaveBeenCalledWith(UPLOAD_COPY.wrongKind("archive.zip"));
    expect(order).toEqual([]);
  });

  it("a drop before the workspace's documents have loaded waits for them instead of failing (review N-8)", async () => {
    useDocumentStore.setState({ workspaceId: null } as never);
    const done = uploadFilesToWorkspace([new File(["a"], "a.pdf")], "w1");
    await tick();
    expect(order).toEqual([]);
    useDocumentStore.setState({ workspaceId: "w1" } as never);
    await tick();
    expect(order).toEqual(["start a.pdf"]);
    release["a.pdf"]!();
    await done;
    expect(toastMock).not.toHaveBeenCalledWith(UPLOAD_COPY.someFailed(1, 1));
    expect(toastMock).toHaveBeenCalledWith(UPLOAD_COPY.uploadedOne("a.pdf"));
  });

  const sized = (name: string, mb: number) => {
    const f = new File(["x"], name);
    Object.defineProperty(f, "size", { value: mb * 1024 * 1024 });
    return f;
  };

  it("a file over 30 MB is named with its size and never sent", async () => {
    await uploadFilesToWorkspace([sized("big-report.pdf", 41)]);
    expect(toastMock).toHaveBeenCalledWith("big-report.pdf is 41 MB. Files can be up to 30 MB.");
    expect(order).toEqual([]);
  });

  it("in a mixed batch the files that fit are sent and the big one is named", async () => {
    const done = uploadFilesToWorkspace([
      sized("a.pdf", 2),
      sized("big.xlsx", 33),
      sized("c.csv", 1),
    ]);
    await tick();
    expect(toastMock).toHaveBeenCalledWith("big.xlsx is 33 MB. Files can be up to 30 MB.");
    expect(order).toEqual(["start a.pdf"]);
    release["a.pdf"]!();
    await tick();
    release["c.csv"]!();
    await done;
    expect(order).not.toContain("start big.xlsx");
    expect(toastMock).toHaveBeenCalledWith(UPLOAD_COPY.uploadedMany(2));
  });

  it("a network failure is worded plainly, naming the file", async () => {
    const { UploadError } = await import("./upload-errors");
    useDocumentStore.setState({
      uploadFile: vi.fn(async () => {
        throw new UploadError(
          "network",
          "Couldn't upload a.pdf. Check your connection and try again."
        );
      }),
    } as never);
    await uploadFilesToWorkspace([new File(["a"], "a.pdf")]);
    expect(toastMock).toHaveBeenCalledWith(
      "Couldn't upload a.pdf. Check your connection and try again."
    );
  });
});
