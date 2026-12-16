// @vitest-environment jsdom

/**
 * The bench's switches (A4): image drawing on or off in one click. On publishes at once; Off asks first in our own
 * dialog; either way one POST with the live version, then the bench reloads its store and Versions.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

import { SWITCH_COPY, SwitchesStrip } from "../switches-strip";

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

const SW = "/admin/moe/bench/content/switches";

function serve(state: { on: boolean; version: number }) {
  apiFetchImpl.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
    if (path === SW && init?.method === "POST") {
      const body = JSON.parse(init.body ?? "{}") as { on: boolean };
      state.on = body.on;
      state.version += 1;
      return Promise.resolve({ version: state.version });
    }
    if (path === SW)
      return Promise.resolve({
        liveVersion: state.version,
        storeOn: true,
        switches: [
          { id: "images", label: "Image drawing", key: "setting:image.enabled", on: state.on },
        ],
      });
    return Promise.reject(Object.assign(new Error("not found"), { status: 404 }));
  });
}

const posts = () =>
  apiFetchImpl.mock.calls.filter(
    ([p, i]) => p === SW && (i as { method?: string })?.method === "POST"
  );

describe("SwitchesStrip", () => {
  it("turns image drawing off only after our own confirm, with one publish of the live version", async () => {
    const state = { on: true, version: 7 };
    serve(state);
    const onPublished = vi.fn();
    render(<SwitchesStrip enabled liveVersion={7} onPublished={onPublished} />);
    const off = await screen.findByRole("button", { name: "Off" });
    expect(screen.getByRole("button", { name: "On" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(off);
    expect(posts()).toHaveLength(0);
    expect(screen.getByText("Turn image drawing off for everyone?")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: SWITCH_COPY.offConfirm }));
    });

    await waitFor(() => expect(onPublished).toHaveBeenCalledTimes(1));
    expect(posts()).toHaveLength(1);
    expect(JSON.parse((posts()[0]![1] as { body: string }).body)).toEqual({
      id: "images",
      on: false,
      expectedVersion: 7,
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Off" }).getAttribute("aria-pressed")).toBe("true")
    );
  });

  it("cancel publishes nothing", async () => {
    serve({ on: true, version: 3 });
    render(<SwitchesStrip enabled liveVersion={3} onPublished={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Off" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(posts()).toHaveLength(0);
  });

  it("turns image drawing on in one click", async () => {
    serve({ on: false, version: 2 });
    const onPublished = vi.fn();
    render(<SwitchesStrip enabled liveVersion={2} onPublished={onPublished} />);
    const onBtn = await screen.findByRole("button", { name: "On" });
    await act(async () => {
      fireEvent.click(onBtn);
    });
    await waitFor(() => expect(onPublished).toHaveBeenCalledTimes(1));
    expect(JSON.parse((posts()[0]![1] as { body: string }).body)).toMatchObject({
      on: true,
      expectedVersion: 2,
    });
  });

  it("says so when someone published in between, and reloads", async () => {
    serve({ on: false, version: 4 });
    const base = apiFetchImpl.getMockImplementation()!;
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) =>
      path === SW && init?.method === "POST"
        ? Promise.reject(
            Object.assign(new Error("moved"), {
              status: 409,
              body: { error: "version_moved", liveVersion: 5, conflicts: [] },
            })
          )
        : base(path, init)
    );
    const onPublished = vi.fn();
    render(<SwitchesStrip enabled liveVersion={4} onPublished={onPublished} />);
    const onBtn = await screen.findByRole("button", { name: "On" });
    await act(async () => {
      fireEvent.click(onBtn);
    });
    expect(await screen.findByText(SWITCH_COPY.moved)).toBeTruthy();
    expect(onPublished).not.toHaveBeenCalled();
  });

  it("is read only without the publish permission", async () => {
    serve({ on: true, version: 1 });
    render(<SwitchesStrip enabled canPublish={false} liveVersion={1} onPublished={vi.fn()} />);
    const off = await screen.findByRole("button", { name: "Off" });
    expect((off as HTMLButtonElement).disabled).toBe(true);
    expect(off.getAttribute("title")).toBe(SWITCH_COPY.noPermission);
  });

  it("shows nothing where the content routes are not on the server", async () => {
    apiFetchImpl.mockRejectedValue(Object.assign(new Error("not found"), { status: 404 }));
    const { container } = render(
      <SwitchesStrip enabled liveVersion={null} onPublished={vi.fn()} />
    );
    await waitFor(() => expect(apiFetchImpl).toHaveBeenCalled());
    expect(container.querySelector("[data-testid=switches-strip]")).toBeNull();
  });
});
