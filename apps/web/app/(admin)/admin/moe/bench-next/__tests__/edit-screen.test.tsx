// @vitest-environment jsdom

/**
 * Edit & publish, wired (B3), against a fake content store: the real key list with its groups and where-lines; Save
 * and Discard per key (never the discard-all route); Reset to default on a key with a stored override; the checks and
 * the diff after a save; Publish takes every pending draft, each with its diff, as one version; Roll back lists every
 * key that changes; the slides catalogue and its kit sit with the decks; the image switch asks first and never drafts; the slide layout menu is
 * read-only; and without the publish permission, one line and no Publish.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import type { VersionRow } from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

// A workflow's step list draws its map with React Flow: the old Bench's stand-in for jsdom.
vi.mock("@xyflow/react", async (importActual) =>
  (await import("./xyflow-mock")).xyflowStandIn(await importActual())
);

import { fakeContent, panel, renderPage, row, settle } from "./harness";

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

const STORYLINE = "prompt:slides.SECTION_ROLE";
const CEILING = "setting:budget.report_ceiling_cents";
const CHIPS = "prompt:agent.CHIPS";
const IMAGES = "setting:image.enabled";
const SKELETONS = "prompt:slides.SKELETONS";

const ROWS = () => [
  row(STORYLINE, { def: "You plan a set of slides. Code draws every slide." }),
  row(CEILING, { def: 400 }),
  row(CHIPS, { def: "Offer chips." }),
  row(IMAGES, { def: 1 }),
  row(SKELETONS, { def: ["panel", "two"] }),
  row("setting:budget.casual.quick.rounds", { def: 2 }),
  row("setting:budget.casual.quick.searches", { def: 3 }),
  row("setting:wf.helper_cents", { def: 40 }),
];

const p = () => within(panel());
const open = (name: RegExp | string) =>
  fireEvent.click(
    p().getByRole("button", { name: name instanceof RegExp ? name : new RegExp(`^${name}`) })
  );
const calls = (state: ReturnType<typeof fakeContent>, method: string, re: RegExp) =>
  state.calls.filter((c) => c.method === method && re.test(c.path));

describe("Edit & publish: the key list", () => {
  it("lists every key by where it shows up, with the total and the research budgets as one entry", async () => {
    fakeContent(apiFetchImpl, { rows: ROWS() });
    await renderPage();
    expect(p().getByText("Grouped by where it shows up. 8 in all.")).toBeTruthy();
    const docs = p().getByRole("group", { name: "Simpledocs" });
    expect(
      within(docs).getByRole("button", {
        name: /Simpledoc ceiling: what one simpledoc may cost us/,
      })
    ).toBeTruthy();
    const research = p().getByRole("group", { name: "Research" });
    expect(within(research).getAllByRole("button", { name: /Research budgets/ })).toHaveLength(1);
    expect(p().getByRole("group", { name: "Workflows" })).toBeTruthy();
    // Search narrows it.
    fireEvent.change(p().getByRole("searchbox"), { target: { value: "ceiling" } });
    expect(panel().querySelectorAll("button[data-key]")).toHaveLength(1);
    fireEvent.change(p().getByRole("searchbox"), { target: { value: "zzzz" } });
    expect(p().getByText(/Nothing matches/)).toBeTruthy();
  });

  it("opens Simpledoc ceiling with its real live value in dollars, its group and its where-line", async () => {
    const rows = ROWS();
    rows[1] = row(CEILING, { def: 400, live: 450 });
    fakeContent(apiFetchImpl, { rows });
    await renderPage();
    open("Simpledoc ceiling");
    expect(
      p().getByRole("heading", { name: "Simpledoc ceiling: what one simpledoc may cost us" })
    ).toBeTruthy();
    const field = p().getByRole("spinbutton", { name: /Simpledoc ceiling/ }) as HTMLInputElement;
    expect(field.value).toBe("4.50");
    expect(p().getByText("Between $0.50 and $20.00. Live: $4.50")).toBeTruthy();
    expect(p().getAllByText("Simpledocs").length).toBeGreaterThan(1);
    expect(p().getByText(/Once a simpledoc has cost us this much/)).toBeTruthy();
  });
});

describe("Edit & publish: drafts", () => {
  it("says a money draft's change in dollars, as its field does", async () => {
    fakeContent(apiFetchImpl, { rows: ROWS() });
    await renderPage();
    open("Simpledoc ceiling");
    fireEvent.change(p().getByRole("spinbutton", { name: /Simpledoc ceiling/ }), {
      target: { value: "4.50" },
    });
    fireEvent.click(p().getByRole("button", { name: "Save draft" }));
    await settle();
    expect(screen.getByText("$4.00 → $4.50")).toBeTruthy();
    expect(screen.queryByText("400 → 450")).toBeNull();
  });

  it("saves a draft: the checks and the diff show; Discard removes only that draft", async () => {
    const state = fakeContent(apiFetchImpl, { rows: ROWS() });
    await renderPage();
    const text = p().getByLabelText("Slides: outline planning role");
    fireEvent.change(text, {
      target: {
        value: "You plan a set of slides. The title is the cover line. Code draws every slide.",
      },
    });
    fireEvent.click(p().getByRole("button", { name: "Save draft" }));
    await settle();
    expect(calls(state, "PUT", /drafts\/prompt%3Aslides\.SECTION_ROLE$/)).toHaveLength(1);
    expect(p().getByText("331 of 2,000 characters")).toBeTruthy();
    expect(p().getByLabelText("Warning")).toBeTruthy();
    expect(
      within(p().getByTestId("bn-diff")).getByText(/The title is the cover line\./)
    ).toBeTruthy();
    // Discard: this key only, never the discard-all route.
    fireEvent.click(p().getByRole("button", { name: "Discard draft" }));
    await settle();
    expect(calls(state, "DELETE", /drafts\/prompt%3Aslides\.SECTION_ROLE$/)).toHaveLength(1);
    expect(calls(state, "DELETE", /drafts$/)).toHaveLength(0);
    expect(p().getByText("Nothing yet: no draft.")).toBeTruthy();
  });

  it("with two drafts, Publish shows both with their diffs and sends them together as one version", async () => {
    const rows = ROWS();
    const state = fakeContent(apiFetchImpl, { rows });
    await renderPage();
    // Draft one: the chips; draft two: the storyline.
    open("Chips under the answer");
    fireEvent.change(p().getByLabelText(/^Chips under the answer/), {
      target: { value: "New chips." },
    });
    fireEvent.click(p().getByRole("button", { name: "Save draft" }));
    await settle();
    open("Slides: outline planning role");
    fireEvent.change(p().getByLabelText("Slides: outline planning role"), {
      target: { value: "A new plan." },
    });
    fireEvent.click(p().getByRole("button", { name: "Save draft" }));
    await settle();
    expect(p().getByRole("button", { name: /My drafts \(2\)/ })).toBeTruthy();
    fireEvent.change(p().getByLabelText("What this changes, in your words"), {
      target: { value: "Covers state the answer." },
    });
    fireEvent.click(p().getByRole("button", { name: "Publish to live" }));
    await settle();
    const dialog = within(screen.getByTestId("bn-publish-dialog"));
    const going = within(dialog.getByRole("list", { name: "Going live" }));
    expect(going.getAllByRole("listitem")).toHaveLength(2);
    expect(going.getByText(STORYLINE)).toBeTruthy();
    expect(going.getByText(CHIPS)).toBeTruthy();
    // Each draft's change against live, in the dialog itself.
    expect(going.getAllByTestId("bn-diff")).toHaveLength(2);
    const diffs = going
      .getAllByTestId("bn-diff")
      .map((d) => d.textContent)
      .join(" | ");
    expect(diffs).toContain("New chips.");
    expect(diffs).toContain("A new plan.");
    fireEvent.click(dialog.getByTestId("bn-publish-confirm"));
    await settle();
    const pub = calls(state, "POST", /\/publish$/);
    expect(pub).toHaveLength(1);
    expect(pub[0]!.body).toEqual({
      expectedVersion: 7,
      keys: expect.arrayContaining([STORYLINE, CHIPS]) as unknown,
      note: "Covers state the answer.",
    });
    expect((pub[0]!.body as { keys: string[] }).keys).toHaveLength(2);
    expect(screen.getByText("Published as version v8.")).toBeTruthy();
    expect(state.rows.get(CHIPS)?.draft).toBeUndefined();
    expect(state.rows.get(STORYLINE)?.draft).toBeUndefined();
  });

  it("Publish shows on a key with no draft when other drafts wait, and says it takes them", async () => {
    const rows = ROWS();
    rows[2] = {
      ...rows[2]!,
      draft: {
        value: "Changed chips.",
        baseVersion: 7,
        baseHash: null,
        changedLive: false,
        tests: [{ id: "size", ok: true }],
        updatedAt: "2026-10-28T10:00:00.000Z",
      },
    };
    fakeContent(apiFetchImpl, { rows });
    await renderPage();
    open("Simpledoc ceiling");
    expect(p().getByText("Nothing yet: no draft.")).toBeTruthy();
    expect(p().getByText("This key has no draft. Publish takes your 1 other draft.")).toBeTruthy();
    fireEvent.click(p().getByRole("button", { name: "Publish to live" }));
    await settle();
    const going = within(
      within(screen.getByTestId("bn-publish-dialog")).getByRole("list", { name: "Going live" })
    );
    expect(going.getAllByRole("listitem")).toHaveLength(1);
    expect(going.getByText(CHIPS)).toBeTruthy();
  });

  it("Reset to default shows on a key with a stored override and saves a draft that reads as the default", async () => {
    const rows = ROWS();
    rows[2] = row(CHIPS, { def: "Offer chips.", live: "Offer three chips." });
    const state = fakeContent(apiFetchImpl, { rows });
    await renderPage();
    open("Chips under the answer");
    fireEvent.click(p().getByRole("button", { name: "Reset to default" }));
    await settle();
    const put = calls(state, "PUT", /drafts\/prompt%3Aagent\.CHIPS$/);
    expect(put).toHaveLength(1);
    expect(put[0]!.body).toEqual({ reset: true });
    expect(p().getByText(/back to the repo default/)).toBeTruthy();
    // The diff runs from live to the default: the words only live has are struck out.
    expect(p().getByTestId("bn-diff").querySelector(".line-through")?.textContent).toContain(
      "three"
    );
    // Already a reset draft: nothing more to reset.
    expect(p().getByRole("button", { name: "Reset to default" }).hasAttribute("disabled")).toBe(
      true
    );
    // A key with no stored override has nothing to reset.
    open("Slides: outline planning role");
    expect(p().queryByRole("button", { name: "Reset to default" })).toBeNull();
  });

  it("lists the slides catalogue and its kit with the decks; the kit resets to default", async () => {
    const rows = [
      ...ROWS(),
      row("slides:kit", { def: { caps: "sentence" }, live: { caps: "upper" } }),
      row("slides:deck/pricing-study", { live: { id: "pricing-study" } }),
    ];
    rows[rows.length - 1] = { ...rows[rows.length - 1]!, default: null };
    const state = fakeContent(apiFetchImpl, { rows });
    await renderPage();
    const decks = within(p().getByRole("group", { name: "Decks" }));
    expect(decks.getByRole("button", { name: /Slide kit/ })).toBeTruthy();
    expect(decks.getByRole("button", { name: /Deck type: pricing-study/ })).toBeTruthy();
    open("Slide kit");
    fireEvent.click(p().getByRole("button", { name: "Reset to default" }));
    await settle();
    expect(calls(state, "PUT", /drafts\/slides%3Akit$/)[0]!.body).toEqual({ reset: true });
    // A deck type made on the Bench has no default: no "Reset to default" (that would remove it).
    open("Deck type: pricing-study");
    expect(p().queryByRole("button", { name: "Reset to default" })).toBeNull();
  });

  it("keeps Publish shut while a check fails, and while live changed under the draft until it is reviewed", async () => {
    const rows = ROWS();
    rows[2] = {
      ...rows[2]!,
      draft: {
        value: "Changed chips.",
        baseVersion: 5,
        baseHash: null,
        changedLive: true,
        tests: [{ id: "size", ok: true }],
        updatedAt: "2026-10-28T10:00:00.000Z",
      },
    };
    fakeContent(apiFetchImpl, {
      rows,
      tests: () => [{ id: "no_secrets", ok: false, why: "Looks like a key" }],
    });
    await renderPage();
    fireEvent.click(p().getByRole("button", { name: /My drafts \(1\)/ }));
    expect(panel().querySelectorAll("button[data-key]")).toHaveLength(1);
    fireEvent.click(p().getByRole("button", { name: "Review" }));
    expect(p().getByRole("heading", { name: /Chips under the answer/ })).toBeTruthy();
    expect(p().getByRole("button", { name: "Publish to live" }).hasAttribute("disabled")).toBe(
      true
    );
    expect(
      p().getByText(/Live changed since your draft. Review it and save it again/)
    ).toBeTruthy();
    // Keeping the draft on the new live saves it again; now its failing check holds Publish.
    fireEvent.click(p().getByRole("button", { name: /Keep my draft on live v7/ }));
    await settle();
    expect(p().getByRole("button", { name: "Publish to live" }).hasAttribute("disabled")).toBe(
      true
    );
    expect(p().getByText(/1 check fails: no_secrets/)).toBeTruthy();
  });
});

describe("Edit & publish: versions, the image switch, read-only keys and permission", () => {
  const versions: VersionRow[] = [
    {
      version: 7,
      prevVersion: 6,
      who: { id: "u1", email: "joshua@example.com", name: "Joshua" },
      at: "2026-10-28T11:05:00.000Z",
      note: "So-what rule",
      changes: [],
      evalId: null,
      evalSummary: null,
      rolledBackFrom: null,
    },
    {
      version: 6,
      prevVersion: 5,
      who: { id: "u2", email: "sam@example.com", name: null },
      at: "2026-10-27T18:40:00.000Z",
      note: "",
      changes: [{ key: CHIPS, before: null, after: "x" }],
      evalId: null,
      evalSummary: null,
      rolledBackFrom: null,
    },
  ];

  it("lists versions by name (else email), and Roll back lists every key that changes", async () => {
    const state = fakeContent(apiFetchImpl, {
      rows: ROWS(),
      versions,
      diff: [
        { key: STORYLINE, a: "new", b: "old" },
        { key: CHIPS, a: "new chips", b: "old chips" },
      ],
    });
    await renderPage();
    expect(p().getByText(/· Joshua$/)).toBeTruthy();
    expect(p().getByText(/· sam@example.com$/)).toBeTruthy();
    // A version with no note says which keys it changed.
    expect(panel().querySelector('[data-version="6"]')?.textContent).toContain(
      "Chips under the answer"
    );
    fireEvent.click(p().getByRole("button", { name: "Roll back" }));
    await settle();
    const dialog = within(screen.getByTestId("bn-publish-dialog"));
    const keys = within(dialog.getByRole("list", { name: "Keys that change" }));
    expect(keys.getAllByRole("listitem")).toHaveLength(2);
    expect(dialog.getByText("2 keys change:")).toBeTruthy();
    fireEvent.click(dialog.getByTestId("bn-publish-confirm"));
    await settle();
    expect(calls(state, "POST", /versions\/6\/rollback$/)[0]!.body).toEqual({
      expectedVersion: 7,
      note: "",
    });
  });

  it("the image switch asks first, then publishes at once, never as a draft", async () => {
    const rows = ROWS();
    // A draft of the switch saved on the old Bench never publishes from here.
    rows[3] = {
      ...rows[3]!,
      draft: {
        value: 0,
        baseVersion: 7,
        baseHash: null,
        changedLive: false,
        tests: [{ id: "range", ok: true }],
        updatedAt: "2026-10-28T10:00:00.000Z",
      },
    };
    const state = fakeContent(apiFetchImpl, { rows });
    await renderPage();
    open("Drawing pictures: off or on");
    expect(p().queryByRole("button", { name: "Publish to live" })).toBeNull();
    fireEvent.click(p().getByRole("checkbox", { name: "Image drawing" }));
    expect(screen.getByText("Turns image drawing off for everyone now.")).toBeTruthy();
    expect(calls(state, "POST", /switches$/)).toHaveLength(0);
    fireEvent.click(screen.getByTestId("bn-image-switch-confirm"));
    await settle();
    expect(calls(state, "POST", /switches$/)[0]!.body).toEqual({
      id: "images",
      on: false,
      expectedVersion: 7,
    });
    expect(calls(state, "PUT", /drafts/)).toHaveLength(0);
  });

  it("shows the slide layout menu read-only, with no Save", async () => {
    fakeContent(apiFetchImpl, { rows: ROWS() });
    await renderPage();
    open("Slides: layout menu");
    expect(p().getByText(/Read-only here/)).toBeTruthy();
    expect(p().queryByRole("button", { name: "Save draft" })).toBeNull();
  });

  it("without the publish permission: one line, no Publish, no Roll back, no Send for publishing", async () => {
    const rows = ROWS();
    rows[0] = {
      ...rows[0]!,
      draft: {
        value: "Drafted.",
        baseVersion: 7,
        baseHash: null,
        changedLive: false,
        tests: [{ id: "size", ok: true }],
        updatedAt: "2026-10-28T10:00:00.000Z",
      },
    };
    fakeContent(apiFetchImpl, { rows, canPublish: false, versions });
    await renderPage();
    expect(screen.getByText("Can edit, can't publish")).toBeTruthy();
    expect(p().getByText("You can't publish from this account.")).toBeTruthy();
    expect(p().queryByRole("button", { name: "Publish to live" })).toBeNull();
    expect(p().queryByRole("button", { name: "Roll back" })).toBeNull();
    expect(screen.queryByText(/Send for publishing/)).toBeNull();
    expect(screen.queryByText(/Mock-up/)).toBeNull();
  });

  it("says when the content store is off, and when the keys can't be read", async () => {
    fakeContent(apiFetchImpl, { rows: ROWS(), storeOn: false });
    await renderPage();
    expect(screen.getByText(/The content store is off on this server/)).toBeTruthy();
    cleanup();
    apiFetchImpl.mockReset();
    apiFetchImpl.mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }));
    await renderPage();
    expect(screen.getByRole("alert").textContent).toMatch(/Couldn't read Moe's keys/);
  });

  it("Try the draft runs one case on draft and live from its button only, with the cap, and shows both and the cost", async () => {
    const state = fakeContent(apiFetchImpl, { rows: ROWS() });
    const content = apiFetchImpl.getMockImplementation()!;
    apiFetchImpl.mockImplementation(
      async (path: string, init?: { method?: string; body?: string }) => {
        if (path.endsWith("/content/workflow-evals")) {
          state.calls.push({ method: "POST", path, body: JSON.parse(init!.body!) as unknown });
          const arm = (usd: number, result: string, status = "done") => ({
            status,
            failedStep: status === "failed" ? "check-sources" : null,
            error: status === "failed" ? "No source for the 2025 figure." : null,
            usd,
            result,
          });
          return {
            cases: [
              {
                input: { text: "How big is UK coffee?" },
                draft: arm(0.12, "About £5bn in 2025 [S1]."),
                live: arm(0.1, "", "failed"),
              },
            ],
            cost: { draftUsd: 0.12, liveUsd: 0.1, deltaUsd: 0.02, paired: 1, against: "live" },
          };
        }
        return content(path, init);
      }
    );
    await renderPage();
    fireEvent.click(p().getByRole("button", { name: /New workflow/ }));
    fireEvent.change(p().getByLabelText(/^Name/), { target: { value: "market-sizing" } });
    fireEvent.click(p().getByRole("button", { name: "Create" }));
    await settle();
    const tryIt = within(p().getByTestId("bn-workflow-try"));
    // Opening the workflow and saving its draft ran nothing.
    expect(calls(state, "POST", /workflow-evals$/)).toHaveLength(0);
    const run = tryIt.getByRole("button", { name: "Run draft and live" });
    expect(run.hasAttribute("disabled")).toBe(true);
    fireEvent.change(tryIt.getByLabelText("Case 1: Question"), {
      target: { value: "How big is UK coffee?" },
    });
    fireEvent.change(tryIt.getByLabelText("Spend at most"), { target: { value: "0.5" } });
    fireEvent.click(run);
    await settle();
    const sent = calls(state, "POST", /workflow-evals$/);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toEqual({
      workflowId: "market-sizing",
      cases: [{ text: "How big is UK coffee?" }],
      capUsd: 0.5,
    });
    const report = within(tryIt.getByTestId("bn-workflow-try-report"));
    expect(report.getByText("Spent: your draft $0.12 · live $0.10")).toBeTruthy();
    expect(report.getByText("Finished · $0.12")).toBeTruthy();
    expect(report.getByText("About £5bn in 2025 [S1].")).toBeTruthy();
    expect(report.getByText("Failed at step check-sources · $0.10")).toBeTruthy();
    expect(report.getByText("No source for the 2025 figure.")).toBeTruthy();
  });

  it("refuses a spend limit outside what the server takes, and sends nothing", async () => {
    const state = fakeContent(apiFetchImpl, { rows: ROWS() });
    await renderPage();
    fireEvent.click(p().getByRole("button", { name: /New workflow/ }));
    fireEvent.change(p().getByLabelText(/^Name/), { target: { value: "market-sizing" } });
    fireEvent.click(p().getByRole("button", { name: "Create" }));
    await settle();
    const tryIt = within(p().getByTestId("bn-workflow-try"));
    fireEvent.change(tryIt.getByLabelText("Case 1: Question"), { target: { value: "A question" } });
    fireEvent.change(tryIt.getByLabelText("Spend at most"), { target: { value: "50" } });
    fireEvent.click(tryIt.getByRole("button", { name: "Run draft and live" }));
    await settle();
    expect(tryIt.getByRole("alert").textContent).toBe("Set a limit between $0.05 and $20.00.");
    expect(calls(state, "POST", /workflow-evals$/)).toHaveLength(0);
  });

  it("New workflow saves its first draft and opens it", async () => {
    const state = fakeContent(apiFetchImpl, { rows: ROWS() });
    await renderPage();
    fireEvent.click(p().getByRole("button", { name: /New workflow/ }));
    fireEvent.change(p().getByLabelText(/^Name/), { target: { value: "market-sizing" } });
    fireEvent.click(p().getByRole("button", { name: "Create" }));
    await settle();
    expect(calls(state, "PUT", /drafts\/workflow%3Amarket-sizing$/)).toHaveLength(1);
    expect(p().getByRole("heading", { name: "Workflow: market-sizing" })).toBeTruthy();
    expect(screen.queryByText(/Retry on failure/)).toBeNull();
  });
});
