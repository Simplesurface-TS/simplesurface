// @vitest-environment jsdom

/** "Try the draft": posts the cases and shows each arm's outcome and the draft-against-live cost. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetch(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

import { EVAL_COPY, WorkflowEval } from "../workflow-eval";

afterEach(() => {
  cleanup();
  apiFetch.mockReset();
});

describe("Try the draft", () => {
  it("runs draft and live on the cases and shows the failed step and the cost", async () => {
    apiFetch.mockResolvedValueOnce({
      cases: [
        {
          input: { text: "q" },
          draft: {
            status: "failed",
            failedStep: "doc",
            error: "$answer names no step above this one",
            usd: 0,
            result: null,
          },
          live: { status: "done", failedStep: null, error: null, usd: 0.04, result: "An answer." },
        },
      ],
      cost: {
        against: "live",
        turns: [{ item: 0, turn: 0, draft: 0, live: 0.04, deltaUsd: -0.04 }],
        paired: 1,
        draftUsd: 0,
        liveUsd: 0.04,
        deltaUsd: -0.04,
      },
    });
    render(<WorkflowEval workflowId="sizer" input="question" />);
    fireEvent.click(screen.getByRole("button", { name: EVAL_COPY.run }));
    const report = await screen.findByTestId("workflow-eval-report");
    expect(report.textContent).toMatch(/failed at doc/);
    expect(report.textContent).toMatch(/names no step above/);
    const [path, init] = apiFetch.mock.calls[0] as [string, { body: string }];
    expect(path).toBe("/admin/moe/bench/content/workflow-evals");
    expect(JSON.parse(init.body)).toMatchObject({ workflowId: "sizer", capUsd: 1 });
  });

  it("refuses cases that are not a list of 1 to 5", () => {
    render(<WorkflowEval workflowId="sizer" input="question" />);
    fireEvent.change(screen.getByRole("textbox", { name: EVAL_COPY.cases }), {
      target: { value: "{}" },
    });
    fireEvent.click(screen.getByRole("button", { name: EVAL_COPY.run }));
    expect(screen.getByText(EVAL_COPY.badCases)).toBeTruthy();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
