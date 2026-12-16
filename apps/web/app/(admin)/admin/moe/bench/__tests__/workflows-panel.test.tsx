// @vitest-environment jsdom

/**
 * The Workflows tab: the workflows and skill-library lists (each with New), the step list (add, remove, reorder,
 * each a draft through the content store's save), and the workflow's map (a fan-out drawn once with "×N").
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ContentKeyRow } from "@simplesurface/shared";

vi.mock("@xyflow/react", async (importActual) =>
  (await import("../../bench-next/__tests__/xyflow-mock")).xyflowStandIn(await importActual())
);
vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

import { WorkflowsPanel } from "../workflows-panel";
import {
  WORKFLOWS_COPY,
  addStep,
  mapTiles,
  moveStep,
  applyStepFields,
  nameError,
  newWorkflow,
  publishedWorkflows,
  removeStep,
  stepFields,
  stepsOf,
  workflowNodeIds,
} from "@/lib/moe-bench/workflow-steps";
import { workflowMembers } from "../bench-views";

afterEach(() => cleanup());

const DEF = {
  title: "Fan out",
  tool: { name: "fan_out", description: "x" },
  input: "list",
  mode: "turn",
  steps: [
    { id: "plan", block: "helper", helper: { brief: "x" } },
    { id: "parts", block: "fanout", over: "$plan.items", helper: { brief: "y" } },
    { id: "back", block: "handoff", to: "moe", from: "$parts" },
  ],
};

const row = (key: string, value: unknown, extra: Partial<ContentKeyRow> = {}): ContentKeyRow =>
  ({
    key,
    kind: key.split(":")[0],
    label: key,
    value: "json",
    slots: [],
    default: null,
    live: value,
    liveHash: "h",
    liveVersion: 3,
    defaultDrift: false,
    ...extra,
  }) as ContentKeyRow;

const ids = (v: unknown) => (stepsOf(v) ?? []).map((s) => s.id);

const store = (rows: ContentKeyRow[]) => ({
  status: "ready" as const,
  data: { liveVersion: 3, storeOn: true, canPublish: true, keys: rows },
  save: vi.fn(async () => ({ tests: [] }) as never),
  discard: vi.fn(async () => {}),
});

describe("a step's small form, and published workflows on the map", () => {
  it("lists a step's fields (the helper's one by one) and reads them back typed", () => {
    const step = {
      id: "parts",
      block: "fanout",
      over: "$plan.items",
      concurrency: 3,
      helper: { brief: "y", tools: ["read"] },
    };
    const fields = stepFields(step);
    expect(fields.map((f) => f.path)).toEqual([
      "over",
      "concurrency",
      "helper.brief",
      "helper.tools",
    ]);
    const edited = fields.map((f) =>
      f.path === "concurrency"
        ? { ...f, text: "5" }
        : f.path === "helper.tools"
          ? { ...f, text: '["read","gather"]' }
          : f
    );
    expect(applyStepFields(step, edited)).toEqual({
      ...step,
      concurrency: 5,
      helper: { brief: "y", tools: ["read", "gather"] },
    });
    expect(() =>
      applyStepFields(step, [{ path: "helper.tools", kind: "json", text: "[read" }])
    ).toThrow(/helper.tools/);
  });

  it("the Map picker offers the published workflows; one lights the nodes its blocks run", () => {
    const rows = [
      row("workflow:fan-out", DEF),
      row("workflow:draft-only", null, { live: null, default: null }),
    ];
    expect(publishedWorkflows(rows).map((p) => [p.key, p.title])).toEqual([
      ["workflow:fan-out", "Fan out"],
    ]);
    const own = workflowNodeIds(DEF);
    expect([...own].sort()).toEqual(["wf.fanout", "wf.handoff", "wf.helper", "wf.runner"]);
    expect(workflowMembers([], "workflow:fan-out", own)).toBe(own);
  });

  it("a step row opens into its form; Save step writes a draft", async () => {
    const s = store([row("workflow:fan-out", DEF)]);
    render(<WorkflowsPanel store={s} editable />);
    fireEvent.click(screen.getByRole("button", { name: /fan-out/ }));
    fireEvent.click(screen.getByRole("button", { name: `${WORKFLOWS_COPY.openStep}: parts` }));
    fireEvent.change(screen.getByRole("textbox", { name: "over" }), {
      target: { value: "$plan.list" },
    });
    fireEvent.click(screen.getByRole("button", { name: WORKFLOWS_COPY.saveStep }));
    await waitFor(() => expect(s.save).toHaveBeenCalledTimes(1));
    const [, body] = s.save.mock.calls[0] as unknown as [string, { value: unknown }];
    expect(stepsOf(body.value)![1]).toMatchObject({ id: "parts", over: "$plan.list" });
  });
});

describe("step list helpers", () => {
  it("adds a block wired to the step above, with a free id", () => {
    const next = addStep(DEF, "check")!;
    expect(ids(next)).toEqual(["plan", "parts", "back", "check"]);
    expect(stepsOf(next)![3]).toMatchObject({ block: "check", on: "$back" });
    expect(ids(addStep(next, "check"))).toContain("check_2");
  });

  it("removes and reorders, and refuses a move off the ends", () => {
    expect(ids(removeStep(DEF, 1))).toEqual(["plan", "back"]);
    expect(ids(moveStep(DEF, 2, -1))).toEqual(["plan", "back", "parts"]);
    expect(moveStep(DEF, 0, -1)).toBeNull();
    expect(moveStep(DEF, 2, 1)).toBeNull();
  });

  it("draws a fan-out once, with ×N", () => {
    expect(mapTiles(DEF).map((t) => [t.id, t.badge])).toEqual([
      ["plan", null],
      ["parts", "×N"],
      ["back", null],
    ]);
  });

  it("checks a new name's form and that it is free, nothing else", () => {
    expect(nameError("workflow", "Bad Name", [])).toMatch(/Lower-case/);
    expect(nameError("workflow", "fan-out", [row("workflow:fan-out", DEF)])).toBe(
      WORKFLOWS_COPY.taken
    );
    expect(nameError("library", "market-size", [])).toBeNull();
    expect(ids(newWorkflow("compare-five"))).toEqual(["answer", "back"]);
  });
});

describe("the Workflows tab", () => {
  it("lists workflows and skills; New makes a first draft under the name", async () => {
    const s = store([
      row("workflow:fan-out", DEF),
      row("library:market-size", { when: "w", body: "b" }),
    ]);
    render(<WorkflowsPanel store={s} editable />);
    expect(screen.getByTestId("list-workflow").textContent).toContain("fan-out");
    expect(screen.getByTestId("list-library").textContent).toContain("market-size");
    fireEvent.click(screen.getByRole("button", { name: WORKFLOWS_COPY.newSkill }));
    fireEvent.change(screen.getByRole("textbox", { name: WORKFLOWS_COPY.newSkill }), {
      target: { value: "regulation" },
    });
    fireEvent.click(screen.getByRole("button", { name: WORKFLOWS_COPY.create }));
    await waitFor(() => expect(s.save).toHaveBeenCalled());
    const [key, body] = s.save.mock.calls[0] as unknown as [string, { value: { when: string } }];
    expect(key).toBe("library:regulation");
    expect(body.value.when).toBeTruthy();
  });

  it("the step list saves each change as a draft, and the map draws the fan-out once", async () => {
    const s = store([row("workflow:fan-out", DEF)]);
    render(<WorkflowsPanel store={s} editable />);
    fireEvent.click(screen.getByRole("button", { name: /fan-out/ }));
    expect(screen.getAllByTestId("fanout-badge")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: `${WORKFLOWS_COPY.up}: back` }));
    await waitFor(() => expect(s.save).toHaveBeenCalledTimes(1));
    const [, body] = s.save.mock.calls[0] as unknown as [string, { value: unknown }];
    expect(ids(body.value)).toEqual(["plan", "back", "parts"]);
    fireEvent.click(screen.getByRole("button", { name: WORKFLOWS_COPY.addStep }));
    await waitFor(() => expect(s.save).toHaveBeenCalledTimes(2));
  });

  it("lists every catalogue kind and the kit; search narrows every list", () => {
    const s = store([
      row("workflow:fan-out", DEF),
      row("slides:deck/board-paper", { id: "board-paper" }),
      row("slides:section/market-size", { id: "market-size" }),
      row("slides:piece/bars", { id: "bars" }),
      row("slides:example/example-kpi-band", { text: "x" }),
      row("slides:kit", { caps: "sentence" }, { label: "Slide kit" }),
    ]);
    render(<WorkflowsPanel store={s} editable />);
    expect(screen.getByTestId("list-slides:deck").textContent).toContain("board-paper");
    expect(screen.getByTestId("list-slides:section").textContent).toContain("market-size");
    expect(screen.getByTestId("list-slides:piece").textContent).toContain("bars");
    expect(screen.getByTestId("list-slides:example").textContent).toContain("example-kpi-band");
    expect(screen.getByTestId("list-slides:kit").textContent).toContain("slides:kit");
    // The kit is one key: no New for it.
    expect(screen.queryByRole("button", { name: /New kit/i })).toBeNull();

    const search = screen.getByRole("searchbox", { name: WORKFLOWS_COPY.search });
    fireEvent.change(search, { target: { value: "kit" } });
    expect(screen.getByTestId("list-slides:kit")).toBeTruthy();
    expect(screen.queryByTestId("list-slides:example")).toBeNull();
    expect(screen.queryByTestId("list-slides:deck")).toBeNull();
    expect(screen.queryByTestId("list-workflow")).toBeNull();
    fireEvent.change(search, { target: { value: "board" } });
    expect(screen.getByTestId("list-slides:deck").textContent).toContain("board-paper");
    expect(screen.queryByTestId("list-slides:kit")).toBeNull();
    fireEvent.change(search, { target: { value: "zzzz" } });
    expect(screen.getByText(WORKFLOWS_COPY.nothingFound)).toBeTruthy();
  });

  it("the kit opens in the JSON editor; Reset to default saves a reset draft", async () => {
    const s = store([row("slides:kit", { caps: "upper" }, { label: "Slide kit" })]);
    render(<WorkflowsPanel store={s} editable />);
    fireEvent.click(screen.getByRole("button", { name: /slides:kit/ }));
    expect(screen.getByTestId("content-editor").getAttribute("data-key")).toBe("slides:kit");
    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    await waitFor(() => expect(s.save).toHaveBeenCalledTimes(1));
    expect(s.save.mock.calls[0]).toEqual(["slides:kit", { reset: true }]);
  });

  it("a catalogue record can be made by name, and a deck type un-drafted and re-drafted in its JSON", async () => {
    const deck = { id: "pricing-study", name: "Pricing study", draft: true };
    const s = store([row("slides:deck/pricing-study", deck, { live: null, default: null })]);
    // The draft the Bench made by name: its value is the draft's.
    s.data.keys[0] = {
      ...s.data.keys[0]!,
      draft: {
        value: deck,
        baseVersion: 3,
        baseHash: null,
        changedLive: false,
        tests: [],
        updatedAt: "2026-11-18T10:00:00.000Z",
      },
    } as ContentKeyRow;
    const { rerender } = render(<WorkflowsPanel store={s} editable />);
    fireEvent.click(screen.getByRole("button", { name: WORKFLOWS_COPY.newOf["slides:section"] }));
    fireEvent.change(
      screen.getByRole("textbox", { name: WORKFLOWS_COPY.newOf["slides:section"] }),
      { target: { value: "pricing" } }
    );
    fireEvent.click(screen.getByRole("button", { name: WORKFLOWS_COPY.create }));
    await waitFor(() => expect(s.save).toHaveBeenCalledTimes(1));
    const [created] = s.save.mock.calls[0] as unknown as [string];
    expect(created).toBe("slides:section/pricing");

    fireEvent.click(screen.getByRole("button", { name: /pricing-study/ }));
    const json = () => screen.getByRole("textbox", { name: "Deck type: pricing-study" });
    const saveWith = async (draft: boolean, n: number) => {
      fireEvent.change(json(), { target: { value: JSON.stringify({ ...deck, draft }) } });
      fireEvent.click(screen.getByRole("button", { name: "Add to drafts" }));
      await waitFor(() => expect(s.save).toHaveBeenCalledTimes(n));
      const [key, body] = s.save.mock.calls[n - 1] as unknown as [string, { value: unknown }];
      expect(key).toBe("slides:deck/pricing-study");
      expect(body.value).toMatchObject({ draft });
    };
    await saveWith(false, 2);
    // The store reads the saved draft back: the editor opens on it, and it can be made a draft again.
    s.data.keys[0] = {
      ...s.data.keys[0]!,
      draft: { ...s.data.keys[0]!.draft!, value: { ...deck, draft: false }, updatedAt: "later" },
    } as ContentKeyRow;
    rerender(<WorkflowsPanel store={s} editable />);
    expect((json() as HTMLTextAreaElement).value).toContain('"draft": false');
    await saveWith(true, 3);
  });

  it("in Watch it shows, but offers no edits", () => {
    render(<WorkflowsPanel store={store([row("workflow:fan-out", DEF)])} editable={false} />);
    expect(screen.queryByRole("button", { name: WORKFLOWS_COPY.newWorkflow })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /fan-out/ }));
    expect(screen.queryByRole("button", { name: WORKFLOWS_COPY.addStep })).toBeNull();
    expect(screen.getByText(WORKFLOWS_COPY.watchOnly)).toBeTruthy();
  });
});
