// @vitest-environment jsdom

/**
 * PersonaEditor — Sprint 16.8 §3.2 unit tests.
 *
 * Acceptance bar:
 *   - Mount fetches the composite persona endpoint
 *   - Status chip reads "Default" when no fork, "Forked · vN" otherwise
 *   - Edit button expands the textarea
 *   - Save fires upsertPersonaFork with promptBody + baseVersion
 *   - Revert fires deletePersonaFork
 *   - Out-of-date warning surfaces when fork.base_version !== globalVersion
 *   - Save disabled when body is empty (Sprint 16.5 toast-on-failure
 *     posture: invalid input → toast not silent no-op)
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const fetchPersonaWithForkMock = vi.hoisted(() => vi.fn());
const upsertPersonaForkMock = vi.hoisted(() => vi.fn());
const deletePersonaForkMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/llmops-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/llmops-api")>("@/lib/llmops-api");
  return {
    ...actual,
    fetchPersonaWithFork: fetchPersonaWithForkMock,
    upsertPersonaFork: upsertPersonaForkMock,
    deletePersonaFork: deletePersonaForkMock,
  };
});

vi.mock("@simplesurface/ui", async () => {
  const actual = await vi.importActual<typeof import("@simplesurface/ui")>("@simplesurface/ui");
  return { ...actual, toast: toastMock };
});

import { PersonaEditor } from "../persona-editor";

afterEach(() => {
  cleanup();
  fetchPersonaWithForkMock.mockReset();
  upsertPersonaForkMock.mockReset();
  deletePersonaForkMock.mockReset();
  toastMock.mockReset();
});

const GLOBAL_BODY = "GLOBAL persona body — analyst sees this when not forked.";

describe("PersonaEditor", () => {
  it("renders 'Default' status chip when no fork exists", async () => {
    fetchPersonaWithForkMock.mockResolvedValueOnce({
      name: "moe-analyst",
      version: "1.0.0",
      body: GLOBAL_BODY,
      fork: null,
    });
    render(<PersonaEditor workspaceId="ws-1" personaName="moe-analyst" />);

    const chip = await screen.findByTestId("persona-editor-status-chip");
    expect(chip.textContent).toBe("Default");
    const editor = screen.getByTestId("persona-editor");
    expect(editor.getAttribute("data-fork-state")).toBe("default");
  });

  it("renders 'Forked' status chip when a fork exists", async () => {
    fetchPersonaWithForkMock.mockResolvedValueOnce({
      name: "moe-analyst",
      version: "1.0.0",
      body: GLOBAL_BODY,
      fork: {
        id: "fork-1",
        workspace_id: "ws-1",
        persona_name: "moe-analyst",
        prompt_body: "FORKED body — British English convention.",
        base_version: "1.0.0",
        created_by: "user-1",
        created_at: "2026-04-30T13:00:00.000Z",
        updated_at: "2026-04-30T13:00:00.000Z",
      },
    });
    render(<PersonaEditor workspaceId="ws-1" personaName="moe-analyst" />);

    const chip = await screen.findByTestId("persona-editor-status-chip");
    expect(chip.textContent).toMatch(/Forked/);
  });

  it("expands the editor on Customize click and shows the global body in the textarea", async () => {
    fetchPersonaWithForkMock.mockResolvedValueOnce({
      name: "moe-analyst",
      version: "1.0.0",
      body: GLOBAL_BODY,
      fork: null,
    });
    render(<PersonaEditor workspaceId="ws-1" personaName="moe-analyst" />);

    fireEvent.click(await screen.findByTestId("persona-editor-edit"));
    const textarea = (await screen.findByTestId("persona-editor-body")) as HTMLTextAreaElement;
    expect(textarea.value).toBe(GLOBAL_BODY);
  });

  it("Save click PUTs upsertPersonaFork with promptBody + baseVersion", async () => {
    fetchPersonaWithForkMock.mockResolvedValueOnce({
      name: "moe-analyst",
      version: "1.0.0",
      body: GLOBAL_BODY,
      fork: null,
    });
    upsertPersonaForkMock.mockResolvedValueOnce({});

    render(<PersonaEditor workspaceId="ws-1" personaName="moe-analyst" />);
    fireEvent.click(await screen.findByTestId("persona-editor-edit"));

    const textarea = (await screen.findByTestId("persona-editor-body")) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: "Custom workspace body — analyst writes British English." },
    });
    fireEvent.click(screen.getByTestId("persona-editor-save"));

    await waitFor(() =>
      expect(upsertPersonaForkMock).toHaveBeenCalledWith("ws-1", "moe-analyst", {
        promptBody: "Custom workspace body — analyst writes British English.",
        baseVersion: "1.0.0",
      })
    );
  });

  it("Revert click DELETEs deletePersonaFork (only available when forked)", async () => {
    fetchPersonaWithForkMock.mockResolvedValueOnce({
      name: "moe-analyst",
      version: "1.0.0",
      body: GLOBAL_BODY,
      fork: {
        id: "fork-1",
        workspace_id: "ws-1",
        persona_name: "moe-analyst",
        prompt_body: "EXISTING fork body",
        base_version: "1.0.0",
        created_by: "user-1",
        created_at: "2026-04-30T13:00:00.000Z",
        updated_at: "2026-04-30T13:00:00.000Z",
      },
    });
    deletePersonaForkMock.mockResolvedValueOnce({ deleted: true });

    render(<PersonaEditor workspaceId="ws-1" personaName="moe-analyst" />);
    fireEvent.click(await screen.findByTestId("persona-editor-edit"));
    fireEvent.click(screen.getByTestId("persona-editor-revert"));

    await waitFor(() => expect(deletePersonaForkMock).toHaveBeenCalledWith("ws-1", "moe-analyst"));
  });

  it("surfaces an out-of-date warning when fork.base_version diverges from global", async () => {
    fetchPersonaWithForkMock.mockResolvedValueOnce({
      name: "moe-analyst",
      version: "2.0.0",
      body: GLOBAL_BODY,
      fork: {
        id: "fork-1",
        workspace_id: "ws-1",
        persona_name: "moe-analyst",
        prompt_body: "Old fork body",
        base_version: "1.0.0",
        created_by: "user-1",
        created_at: "2026-04-30T13:00:00.000Z",
        updated_at: "2026-04-30T13:00:00.000Z",
      },
    });
    render(<PersonaEditor workspaceId="ws-1" personaName="moe-analyst" />);

    const warning = await screen.findByTestId("persona-editor-out-of-date");
    expect(warning.textContent).toMatch(/v2\.0\.0/);
    const editor = screen.getByTestId("persona-editor");
    expect(editor.getAttribute("data-out-of-date")).toBe("true");
  });

  it("Save disabled when textarea is cleared to empty", async () => {
    fetchPersonaWithForkMock.mockResolvedValueOnce({
      name: "moe-analyst",
      version: "1.0.0",
      body: GLOBAL_BODY,
      fork: null,
    });
    render(<PersonaEditor workspaceId="ws-1" personaName="moe-analyst" />);
    fireEvent.click(await screen.findByTestId("persona-editor-edit"));
    const textarea = (await screen.findByTestId("persona-editor-body")) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "" } });
    const saveBtn = screen.getByTestId("persona-editor-save") as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
  });
});
