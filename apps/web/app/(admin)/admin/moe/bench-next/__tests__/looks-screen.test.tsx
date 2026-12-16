// @vitest-environment jsdom

/**
 * Looks (S6, the Looks studio): every look listed with its swatches and state (live, draft, switched off, the built-in
 * one); filtered and picked one or many; the picked ones drawn by the preview route, live beside your draft, with the
 * failing checks shown; an import's per-record results; switching looks off saves drafts with the flag set; and
 * Publish selected sends exactly the picked looks' keys.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import type {
  ContentKeyRow,
  LookPreview,
  LooksImportResponse,
  SlideLookRecord,
} from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

import { readLooksImport } from "@/lib/moe-bench/looks-api";

import { fakeContent, panel, PASSING, renderPage, row, settle, tab } from "./harness";

const look = (name: string, extra: Partial<SlideLookRecord> = {}): SlideLookRecord => ({
  name,
  when: `${name} decks.`,
  tags: ["test"],
  palette: { slides: { ground: "#FAFAF7", title: "#0B2545", accent: "#13315C" } },
  kit: {},
  ...extra,
});

const draftOf = (value: unknown) => ({
  value,
  baseVersion: 7,
  baseHash: null,
  changedLive: false,
  tests: PASSING,
  updatedAt: "2026-11-25T10:00:00.000Z",
});

/** A look row: live and/or your draft. */
function lookRow(
  id: string,
  o: { live?: SlideLookRecord; draft?: SlideLookRecord }
): ContentKeyRow {
  return {
    ...row(`slides:look/${id}`),
    default: null,
    live: o.live ?? null,
    ...(o.draft ? { draft: draftOf(o.draft) } : {}),
  };
}

const ROWS = () => [
  lookRow("harbour", { live: look("Harbour") }),
  lookRow("slate", { draft: look("Slate") }),
  lookRow("ember", { live: look("Ember", { draft: true }) }),
  lookRow("fern", {
    live: look("Fern"),
    draft: look("Fern", { palette: { slides: { accent: "#2F7D32" } } }),
  }),
];

const page = (key: string, name: string, sample: string, fails?: string) => ({
  key,
  sample,
  name,
  html: `<section class="ss-slide">${name}</section>`,
  checks: [
    { id: "fit" as const, ok: true },
    { id: "type" as const, ok: true },
    fails
      ? { id: "contrast" as const, ok: false, why: fails }
      : { id: "contrast" as const, ok: true },
  ],
});

const preview = (id: string, draft: boolean): LookPreview =>
  id === "slate" && !draft
    ? { id, found: false, css: "", slides: [], contrast: [] }
    : {
        id,
        found: true,
        name: id,
        css: ".ss-slide{}",
        slides: [
          page(`battery/cover`, "Cover", "battery"),
          page(
            `battery/s_00000010`,
            "Capacity outlook",
            "battery",
            draft && id === "fern" ? "Body text on the page: 2.1:1, under 4.5:1" : undefined
          ),
          page(`example/example-kpi-band`, "Example: kpi band", "examples"),
        ],
        contrast: [],
      };

function setup(rows: ContentKeyRow[] = ROWS()) {
  const state = fakeContent(apiFetchImpl, { rows });
  const base = apiFetchImpl.getMockImplementation()!;
  const looksCalls: { path: string; body: unknown }[] = [];
  apiFetchImpl.mockImplementation(
    async (path: string, init?: { method?: string; body?: string }) => {
      if (!path.startsWith("/admin/moe/looks/")) return base(path, init);
      const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
      looksCalls.push({ path, body });
      if (path.endsWith("/preview")) {
        const ids = body.ids as string[];
        return {
          draft: body.draft === true,
          looks: ids.map((id) => preview(id, body.draft === true)),
        };
      }
      if (path.endsWith("/import")) {
        const records = body.records as { id: string; record: SlideLookRecord }[];
        // The route saves the good ones as drafts: the keys read again shows them.
        for (const r of records.filter((x) => x.id !== "bad"))
          state.rows.set(`slides:look/${r.id}`, lookRow(r.id, { draft: r.record }));
        const out: LooksImportResponse = {
          saved: records.filter((r) => r.id !== "bad").length,
          rejected: records.filter((r) => r.id === "bad").length,
          results: records.map((r) =>
            r.id === "bad"
              ? {
                  id: r.id,
                  key: "slides:look/bad",
                  status: "rejected",
                  reasons: ["palette.slides.ground: a colour as #RRGGBB"],
                }
              : { id: r.id, key: `slides:look/${r.id}`, status: "saved" }
          ),
        };
        return out;
      }
      throw Object.assign(new Error(`unmocked ${path}`), { status: 404 });
    }
  );
  return { state, looksCalls };
}

async function looksTab() {
  await renderPage();
  fireEvent.click(tab("Looks"));
  return within(panel());
}

const grid = (p: ReturnType<typeof within>) => within(p.getByRole("list", { name: "Every look" }));
const card = (p: ReturnType<typeof within>, id: string) =>
  within(
    p.getByRole("list", { name: "Every look" }).querySelector(`[data-look="${id}"]`) as HTMLElement
  );

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

describe("Looks", () => {
  it("lists every look with its swatches and state, the built-in one first, and filters them", async () => {
    setup();
    const p = await looksTab();
    expect(tab("Looks").getAttribute("aria-selected")).toBe("true");
    expect(p.getByText(/5 looks/)).toBeTruthy();
    const names = grid(p)
      .getAllByRole("checkbox")
      .map((c) => c.getAttribute("aria-label"));
    expect(names).toEqual([
      "Select Classic",
      "Select Ember",
      "Select Fern",
      "Select Harbour",
      "Select Slate",
    ]);
    expect(card(p, "classic").getByText("Built in")).toBeTruthy();
    expect(card(p, "harbour").getByText("Live")).toBeTruthy();
    expect(card(p, "slate").getByText("Draft")).toBeTruthy();
    expect(card(p, "fern").getByText("Changed")).toBeTruthy();
    expect(card(p, "ember").getByText("Off")).toBeTruthy();
    // Swatches: the record's colours, the theme's where it leaves one out.
    const swatch = p
      .getByRole("list", { name: "Every look" })
      .querySelector('[data-look="harbour"] i');
    expect((swatch as HTMLElement).style.background).toBe("rgb(250, 250, 247)");

    fireEvent.click(p.getByRole("button", { name: "Drafts" }));
    expect(
      grid(p)
        .getAllByRole("checkbox")
        .map((c) => c.getAttribute("aria-label"))
    ).toEqual(["Select Fern", "Select Slate"]);
    fireEvent.click(p.getByRole("button", { name: "Switched off" }));
    expect(grid(p).getAllByRole("checkbox")).toHaveLength(1);
    fireEvent.click(p.getByRole("button", { name: "All" }));
    fireEvent.change(p.getByRole("searchbox", { name: "Find a look" }), {
      target: { value: "harb" },
    });
    expect(grid(p).getAllByRole("checkbox")).toHaveLength(1);
  });

  it("draws the picked looks live beside your draft, with the failing checks, and never before Draw", async () => {
    const { looksCalls } = setup();
    const p = await looksTab();
    const draw = () => p.getByRole("button", { name: /^Draw|^Pick looks/ }) as HTMLButtonElement;
    expect(draw().disabled).toBe(true);
    fireEvent.click(p.getByRole("checkbox", { name: "Select Fern" }));
    fireEvent.click(p.getByRole("checkbox", { name: "Select Slate" }));
    expect(draw().textContent).toBe("Draw 2 looks");
    expect(looksCalls).toEqual([]);
    fireEvent.click(draw());
    await settle();
    expect(looksCalls.map((c) => c.body)).toEqual([
      { ids: ["fern", "slate"], draft: false },
      { ids: ["fern", "slate"], draft: true },
    ]);
    const sheet = within(screen.getByTestId("bn-contact-sheet"));
    const fern = within(sheet.getByRole("region", { name: "Contact sheet: Fern" }));
    // The battery deck by default: its cover and its page, live and draft each.
    expect(fern.getByRole("group", { name: "Cover, Live" })).toBeTruthy();
    expect(fern.getByRole("group", { name: "Capacity outlook, Draft" })).toBeTruthy();
    expect(fern.queryByRole("group", { name: "Example: kpi band, Live" })).toBeNull();
    expect(fern.getByText("1 page has a failing check")).toBeTruthy();
    expect(fern.getByText("contrast: Body text on the page: 2.1:1, under 4.5:1")).toBeTruthy();
    expect(fern.getAllByTitle("Cover").length).toBe(2);
    // A look never published has no live pages.
    const slate = within(sheet.getByRole("region", { name: "Contact sheet: Slate" }));
    expect(slate.getAllByText("Not live yet").length).toBeGreaterThan(0);
    // Another sample shows other pages.
    fireEvent.change(p.getByRole("combobox", { name: "Sample" }), {
      target: { value: "examples" },
    });
    expect(fern.getByRole("group", { name: "Example: kpi band, Live" })).toBeTruthy();
  });

  it("imports pasted looks, shows each record's result, and lists the saved ones as drafts", async () => {
    const { looksCalls } = setup([lookRow("harbour", { live: look("Harbour") })]);
    const p = await looksTab();
    const json = JSON.stringify([
      { id: "dune", record: look("Dune") },
      { id: "bad", record: look("Bad", { palette: { slides: { ground: "pink" } } }) },
    ]);
    fireEvent.change(p.getByRole("textbox", { name: "Looks JSON" }), { target: { value: json } });
    fireEvent.click(p.getByRole("button", { name: "Import as drafts" }));
    await settle();
    expect(looksCalls[0]).toMatchObject({
      path: "/admin/moe/looks/import",
      body: { records: [{ id: "dune" }, { id: "bad" }] },
    });
    const results = within(screen.getByTestId("bn-import-results"));
    expect(results.getByRole("status").textContent).toBe("1 saved as a draft · 1 rejected");
    expect(results.getByText("dune: saved as a draft")).toBeTruthy();
    expect(results.getByText("bad: palette.slides.ground: a colour as #RRGGBB")).toBeTruthy();
    expect(card(p, "dune").getByText("Draft")).toBeTruthy();
  });

  it("says why an import can't be read, and sends nothing", async () => {
    const { looksCalls } = setup();
    const p = await looksTab();
    fireEvent.change(p.getByRole("textbox", { name: "Looks JSON" }), {
      target: { value: '[{"name": 1}]' },
    });
    fireEvent.click(p.getByRole("button", { name: "Import as drafts" }));
    await settle();
    expect(p.getByRole("alert").textContent).toBe('Item 1 has no "id".');
    expect(looksCalls).toEqual([]);
  });

  it("switches picked looks off by saving drafts with the flag set", async () => {
    const { state } = setup();
    const p = await looksTab();
    fireEvent.click(p.getByRole("checkbox", { name: "Select Harbour" }));
    fireEvent.click(p.getByRole("checkbox", { name: "Select Classic" }));
    fireEvent.click(p.getByRole("button", { name: "Switch off" }));
    await settle();
    const puts = state.calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => c.path)).toEqual([
      `/admin/moe/bench/content/drafts/${encodeURIComponent("slides:look/harbour")}`,
    ]);
    expect((puts[0]!.body as { value: SlideLookRecord }).value.draft).toBe(true);
    expect(p.getByText("1 look switched off in your drafts.")).toBeTruthy();
    expect(card(p, "harbour").getByText("Off")).toBeTruthy();
  });

  it("publishes exactly the picked looks' drafts", async () => {
    const { state } = setup();
    const p = await looksTab();
    const publish = () => p.getByRole("button", { name: /^Publish selected/ }) as HTMLButtonElement;
    expect(publish().disabled).toBe(true);
    fireEvent.click(p.getByRole("checkbox", { name: "Select Harbour" }));
    expect(publish().disabled).toBe(true);
    expect(p.getByText("None of the picked looks has a draft to publish.")).toBeTruthy();
    fireEvent.click(p.getByRole("checkbox", { name: "Select Slate" }));
    fireEvent.click(p.getByRole("checkbox", { name: "Select Fern" }));
    expect(publish().textContent).toBe("Publish selected (2)");
    fireEvent.click(publish());
    await settle();
    const dialog = within(screen.getByTestId("bn-publish-dialog"));
    expect(
      within(dialog.getByRole("list", { name: "Going live" })).getAllByRole("listitem")
    ).toHaveLength(2);
    fireEvent.click(dialog.getByTestId("bn-publish-confirm"));
    await settle();
    const post = state.calls.find((c) => c.method === "POST" && c.path.endsWith("/publish"));
    expect((post?.body as { keys: string[] }).keys.sort()).toEqual([
      "slides:look/fern",
      "slides:look/slate",
    ]);
  });
});

describe("readLooksImport", () => {
  it("reads the route's shape, records with their id, and records by id", () => {
    const rec = look("A");
    expect(readLooksImport(JSON.stringify([{ id: "a", record: rec }]))).toEqual({
      records: [{ id: "a", record: rec }],
    });
    expect(readLooksImport(JSON.stringify([{ id: "a", ...rec }]))).toEqual({
      records: [{ id: "a", record: rec }],
    });
    expect(readLooksImport(JSON.stringify({ a: rec }))).toEqual({
      records: [{ id: "a", record: rec }],
    });
    expect(readLooksImport("nope")).toMatchObject({
      error: expect.stringMatching(/^This isn't JSON/),
    });
    expect(readLooksImport("[]")).toEqual({ error: "There are no looks in it." });
  });
});
