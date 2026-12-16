// @vitest-environment jsdom

/** Looks S7: "Use my template" reads a workspace file into a look, shows it, and picks it. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { UseMyTemplate } from "../use-my-template";
import { fontsShownLine } from "@/lib/api-workspace-looks";

const apiFetchMock = vi.fn();
const uploadMock = vi.fn();
vi.mock("@/lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
  apiUploadFile: (...args: unknown[]) => uploadMock(...args),
}));

const LOOK = {
  id: "ws-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: "Acme Brand",
  when: "Your template",
  tags: ["your-template"],
  swatches: ["#FFFFFF", "#1B2A4A", "#7B1FA2"],
};
const REPLY = {
  look: LOOK,
  checks: {
    contrastFixes: [],
    fonts: [
      { role: "body", from: "Verdana", to: "Inter" },
      { role: "title", from: "Verdana", to: "Inter" },
    ],
    logo: true,
  },
};

afterEach(() => {
  cleanup();
  apiFetchMock.mockReset();
  uploadMock.mockReset();
});

describe("UseMyTemplate", () => {
  it("lists the workspace's PowerPoint files, reads one, shows its look and picks it", async () => {
    apiFetchMock.mockImplementation(async (path: string) =>
      path.endsWith("/documents")
        ? [
            { id: "d1", title: "Acme_Brand.potx", format: "pptx" },
            { id: "d2", title: "notes.pdf", format: "pdf" },
          ]
        : REPLY
    );
    const onPick = vi.fn();
    render(<UseMyTemplate workspaceId="w1" onPick={onPick} />);
    fireEvent.click(screen.getByRole("button", { name: "Use my template" }));
    await screen.findByRole("button", { name: "Acme_Brand.potx" });
    expect(screen.queryByRole("button", { name: "notes.pdf" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Acme_Brand.potx" }));
    await screen.findByText("Acme Brand");
    expect(apiFetchMock).toHaveBeenCalledWith(
      "/workspaces/w1/looks/from-template",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ documentId: "d1" }) })
    );
    expect(screen.getByText(/Fonts shown as Inter/)).toBeTruthy();
    expect(screen.getByTestId("template-look-swatches").children).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Use this style" }));
    expect(onPick).toHaveBeenCalledWith(LOOK);
  });

  it("refuses a file that is not a template before uploading it", async () => {
    apiFetchMock.mockResolvedValue([]);
    render(<UseMyTemplate workspaceId="w1" onPick={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Use my template" }));
    await screen.findByText("No PPTX or POTX files here yet.");
    const input = screen.getByTestId("use-my-template-file") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "a.pdf")] } });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/\.pptx or \.potx/));
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("says why when a viewer tries", async () => {
    apiFetchMock.mockImplementation(async (path: string) => {
      if (path.endsWith("/documents")) return [{ id: "d1", title: "a.pptx", format: "pptx" }];
      throw new Error("insufficient_role");
    });
    render(<UseMyTemplate workspaceId="w1" onPick={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Use my template" }));
    fireEvent.click(await screen.findByRole("button", { name: "a.pptx" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/owners and editors/)
    );
  });
  // Staging walk, 26 Nov: a template whose look fails its checks fell to "Try again", which can never work.
  it("a template whose look can't be made readable says so plainly, with no internal words", async () => {
    apiFetchMock.mockImplementation(async (path: string) => {
      if (path.endsWith("/documents")) return [{ id: "d1", title: "a.pptx", format: "pptx" }];
      throw new Error("look_checks_failed");
    });
    render(<UseMyTemplate workspaceId="w1" onPick={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Use my template" }));
    fireEvent.click(await screen.findByRole("button", { name: "a.pptx" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "This template's colours or fonts can't be made readable on slides, so it can't become a style. Try another template, or pick a style below."
    );
    expect(alert.textContent).not.toMatch(/try again|look_checks|registry|contrast/i);
  });

  it("an error it has no words for still falls to Try again", async () => {
    apiFetchMock.mockImplementation(async (path: string) => {
      if (path.endsWith("/documents")) return [{ id: "d1", title: "a.pptx", format: "pptx" }];
      throw new Error("HTTP 500");
    });
    render(<UseMyTemplate workspaceId="w1" onPick={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Use my template" }));
    fireEvent.click(await screen.findByRole("button", { name: "a.pptx" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The template could not be read. Try again."
    );
  });
});

describe("fontsShownLine", () => {
  it("names each mapped face once; none when every face is kept", () => {
    expect(fontsShownLine(REPLY.checks as never)).toBe("Fonts shown as Inter");
    expect(fontsShownLine({ fonts: [{ role: "body", from: "Inter", to: "Inter" }] })).toBeNull();
  });
});
