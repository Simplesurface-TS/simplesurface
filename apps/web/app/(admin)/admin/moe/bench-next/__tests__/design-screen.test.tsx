// @vitest-environment jsdom

/**
 * Design (B5a): the one slide theme there is, from the real skill file. Every field and the measured fonts show; a
 * changed accent saved as a draft reaches the draft's sample deck beside live; the fit checks show for both and warn
 * without shutting Publish; Publish sends the theme key only; layouts and charts are listed read-only; no control
 * without a backend is left.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import {
  MEASURED_FONTS,
  SLIDE_THEME_KEY,
  themeFromSkill,
  themeToSkill,
} from "@simplesurface/shared/design";
import type { ContentKeyRow, VersionRow } from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

/** A draft set in Times New Roman gets one sample page a fit check failed (V6), as a long headline would. */
vi.mock("@/lib/moe-bench/theme-sample", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/moe-bench/theme-sample")>();
  return {
    ...real,
    sampleLibrary: (palette: Parameters<typeof real.sampleLibrary>[0]) => {
      const lib = real.sampleLibrary(palette);
      if (palette.font !== "Times New Roman") return lib;
      const pages = lib.pages.map((p) =>
        p.key === "lib:b-line"
          ? {
              kind: "failed" as const,
              key: p.key,
              section: p.section,
              page: p.page,
              label: p.label,
              notes: null,
              reason: "Not drawn",
              badge: {
                tone: "plain" as const,
                text: "Not drawn",
                detail: ["V6: The headline runs to 3 lines; it has 2"],
              },
            }
          : p
      );
      return { ...lib, pages };
    },
  };
});

import { fakeContent, panel, PASSING, renderPage, row, settle, tab } from "./harness";

const ROOT = path.resolve(__dirname, "../../../../../../../..");
const THEME = readFileSync(
  path.join(ROOT, "packages/shared/skills/design/theme/SKILL.md"),
  "utf8"
).replace(/\r\n/g, "\n");

const themeRow = (draft?: string): ContentKeyRow => ({
  ...row(SLIDE_THEME_KEY, { def: THEME }),
  ...(draft !== undefined
    ? {
        draft: {
          value: draft,
          baseVersion: 7,
          baseHash: null,
          changedLive: false,
          tests: PASSING,
          updatedAt: "2026-10-28T14:31:00.000Z",
        },
      }
    : {}),
});

/** Another key with a draft: Publish on Design must never send it. */
const otherDraft = (): ContentKeyRow => ({
  ...row("prompt:slides.SECTION_ROLE"),
  draft: {
    value: "Changed.",
    baseVersion: 7,
    baseHash: null,
    changedLive: false,
    tests: PASSING,
    updatedAt: "2026-10-28T14:00:00.000Z",
  },
});

const version = (v: number): VersionRow => ({
  version: v,
  prevVersion: v - 1,
  at: "2026-10-28T10:00:00Z",
  who: null,
  note: "",
  changes: [],
  evalId: null,
  evalSummary: null,
  rolledBackFrom: null,
});

const design = async () => {
  await renderPage();
  fireEvent.click(tab("Design"));
  return within(panel());
};
const field = (p: ReturnType<typeof within>, label: string) =>
  p.getByLabelText(label, { selector: "input:not([type=color])" }) as HTMLInputElement;
const fitOf = (side: "live" | "draft") =>
  within(panel().querySelector(`[data-fit=${side}]`) as HTMLElement);

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

describe("the Bench: Design", () => {
  it("shows the live theme with every field, the measured fonts, and layouts and charts read-only", async () => {
    fakeContent(apiFetchImpl, { rows: [themeRow()] });
    const p = await design();
    expect(p.getByRole("heading", { name: "Slide theme" })).toBeTruthy();
    expect(p.getAllByText("Live").length).toBeGreaterThan(0);
    const t = themeFromSkill(THEME);
    expect(field(p, "Background").value).toBe(t.paper);
    expect(field(p, "Highlights").value).toBe(t.accent);
    expect(field(p, "Footers and sources").value).toBe(t.inkFaint);
    expect(field(p, "Gridlines").value).toBe(t.gridline);
    expect(field(p, "Forecast values").value).toBe(t.forecast);
    expect(field(p, "Series 6").value).toBe(t.series[5]);
    expect(field(p, "Header text").value).toBe(t.tableHeadInk);
    expect(field(p, "High fill").value).toBe(t.rating.High.bg);
    expect(field(p, "Low dot").value).toBe(t.rating.Low.mark);
    // Every colour in the theme has its field: 17 named, 6 series, 9 rating.
    expect(p.getAllByLabelText(/colour picker$/)).toHaveLength(32);
    const font = p.getByLabelText("Font") as HTMLSelectElement;
    expect(font.value).toBe("Arial");
    expect([...font.options].map((o) => o.value)).toEqual([...MEASURED_FONTS]);
    // Layouts and charts from the code, read-only: no buttons in them.
    const layouts = p.getByRole("list", { name: "Layouts" });
    expect(within(layouts).getAllByRole("listitem")).toHaveLength(5);
    expect(within(layouts).getByText("Panel")).toBeTruthy();
    expect(within(layouts).queryAllByRole("button")).toHaveLength(0);
    expect(p.getByText("Layouts change in code for now.")).toBeTruthy();
    const charts = p.getByRole("list", { name: "Charts" });
    expect(within(charts).getAllByRole("listitem")).toHaveLength(9);
    expect(within(charts).getByText("Waterfall")).toBeTruthy();
    expect(within(charts).queryAllByRole("button")).toHaveLength(0);
    // Live fits; no draft yet.
    expect(fitOf("live").getByText(/^All \d+ sample slides fit$/)).toBeTruthy();
    expect(fitOf("draft").getByText("No draft yet.")).toBeTruthy();
  });

  it("leaves no control without a backend, and no sample-data line", async () => {
    fakeContent(apiFetchImpl, { rows: [themeRow()] });
    const p = await design();
    for (const gone of [
      /Add layout/,
      /PowerPoint$/,
      /Type sizes/,
      /On every page/,
      /Chart variants/,
      /Target line/,
      /Rubric/i,
      /Sample data; nothing here changes Moe/,
    ])
      expect(p.queryByText(gone)).toBeNull();
    expect(screen.queryByRole("button", { name: "Screen" })).toBeNull();
    expect(p.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("saves a changed accent as a draft into the skill text, and the draft deck draws it beside live", async () => {
    const state = fakeContent(apiFetchImpl, { rows: [themeRow()] });
    const p = await design();
    const save = () => p.getByRole("button", { name: "Save draft" }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    fireEvent.change(field(p, "Highlights"), { target: { value: "#AA3311" } });
    expect(save().disabled).toBe(false);
    fireEvent.click(save());
    await settle();
    const put = state.calls.find((c) => c.method === "PUT");
    expect(put?.path).toBe(
      `/admin/moe/bench/content/drafts/${encodeURIComponent(SLIDE_THEME_KEY)}`
    );
    const value = (put?.body as { value: string }).value;
    expect(value).toBe(themeToSkill(THEME, { ...themeFromSkill(THEME), accent: "#AA3311" }));
    // The draft side now draws with the new accent; live does not.
    expect(p.getByText(/^Your draft · saved/)).toBeTruthy();
    const draftCover = p.getByRole("group", { name: "Cover, Your draft" });
    const liveCover = p.getByRole("group", { name: "Cover, Live" });
    expect(draftCover.innerHTML).toContain("#AA3311");
    expect(liveCover.innerHTML).not.toContain("#AA3311");
    expect(fitOf("draft").getByText(/^All \d+ sample slides fit$/)).toBeTruthy();
    // The form starts again from the saved draft.
    expect(field(p, "Highlights").value).toBe("#AA3311");
    expect(save().disabled).toBe(true);
  });

  it("refuses a colour that isn't #RRGGBB", async () => {
    fakeContent(apiFetchImpl, { rows: [themeRow()] });
    const p = await design();
    fireEvent.change(field(p, "Headlines"), { target: { value: "navy" } });
    expect(p.getByText("Write each colour as #RRGGBB: titleInk.")).toBeTruthy();
    expect((p.getByRole("button", { name: "Save draft" }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });

  it("a draft that doesn't fit warns, Publish stays open, and it sends the theme key only", async () => {
    const draft = themeToSkill(THEME, { ...themeFromSkill(THEME), font: "Times New Roman" });
    const state = fakeContent(apiFetchImpl, { rows: [themeRow(draft), otherDraft()] });
    const p = await design();
    expect(fitOf("live").getByText(/^All \d+ sample slides fit$/)).toBeTruthy();
    expect(
      fitOf("draft").getByText("Line chart: The headline runs to 3 lines; it has 2")
    ).toBeTruthy();
    expect(fitOf("draft").getByText("V6")).toBeTruthy();
    expect(p.getByRole("group", { name: "Line chart, Your draft, does not fit" })).toBeTruthy();
    expect(p.getByText(/^Not drawn: The headline runs to 3 lines/)).toBeTruthy();
    expect(p.getByText(/1 slide doesn't fit in your draft\. Publishing still works/)).toBeTruthy();
    const publish = p.getByRole("button", { name: "Publish to live" }) as HTMLButtonElement;
    expect(publish.disabled).toBe(false);
    fireEvent.click(publish);
    await settle();
    const dialog = within(screen.getByTestId("bn-publish-dialog"));
    const going = within(dialog.getByRole("list", { name: "Going live" }));
    expect(going.getAllByRole("listitem")).toHaveLength(1);
    expect(going.getByText(SLIDE_THEME_KEY)).toBeTruthy();
    fireEvent.click(dialog.getByTestId("bn-publish-confirm"));
    await settle();
    const post = state.calls.find((c) => c.method === "POST" && c.path.endsWith("/publish"));
    expect((post?.body as { keys: string[] }).keys).toEqual([SLIDE_THEME_KEY]);
  });

  it("a draft whose theme can't be read says so, can be discarded, and can't be published", async () => {
    const state = fakeContent(apiFetchImpl, { rows: [themeRow("# Slide theme\n\nNo block.")] });
    const p = await design();
    expect(p.getAllByText(/can't be read/).length).toBeGreaterThan(0);
    const publish = p.getByRole("button", { name: "Publish to live" }) as HTMLButtonElement;
    expect(publish.disabled).toBe(true);
    fireEvent.click(p.getByRole("button", { name: "Discard draft" }));
    await settle();
    expect(state.calls.some((c) => c.method === "DELETE" && c.path.endsWith("/drafts"))).toBe(
      false
    );
    expect(
      state.calls.some(
        (c) =>
          c.method === "DELETE" && c.path.endsWith(`/drafts/${encodeURIComponent(SLIDE_THEME_KEY)}`)
      )
    ).toBe(true);
  });

  it("shows Versions with roll back", async () => {
    fakeContent(apiFetchImpl, {
      rows: [themeRow()],
      versions: [{ ...version(7), note: "Teal accent" }, version(6)],
    });
    const p = await design();
    expect(p.getByText("Teal accent")).toBeTruthy();
    expect(p.getByRole("button", { name: "Roll back" })).toBeTruthy();
  });
});
