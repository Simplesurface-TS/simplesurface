// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ReconciliationCard, type ReconciliationOption } from "../ReconciliationCard";

const apiFetchMock = vi.fn();
vi.mock("../../../lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

afterEach(() => {
  cleanup();
  apiFetchMock.mockReset();
});

beforeEach(() => {
  apiFetchMock.mockReset();
});

const optA: ReconciliationOption = {
  factId: "fact-A",
  label: "Use $14B (Reuters)",
  displayValue: "$14.0B",
  confidence: "med",
  sourceTitle: "Reuters Indian BI Report 2024",
  sourceId: "src-reuters",
  claim: { value: 14_000_000_000, currency: "USD" },
};

const optB: ReconciliationOption = {
  factId: "fact-B",
  label: "Use $9B (IDC)",
  displayValue: "$9.0B",
  confidence: "high",
  sourceTitle: "IDC FY24 BI Software India",
  sourceId: "src-idc",
  claim: { value: 9_000_000_000, currency: "USD" },
};

const newFactResponse = {
  id: "new-fact-uuid",
  workspace_id: "ws-1",
  entity_id: "entity-1",
  predicate_id: "market.tam",
  predicate_version: 1,
  claim: optA.claim,
  source_id: "src-reuters",
  confidence: "med",
  valid_from: "2026-04-28T00:00:00.000Z",
  valid_to: null,
  invalid_at: null,
  supersedes_fact_id: "fact-A",
  created_by: "user:joshua@simplesurface.com",
  created_at: "2026-04-28T00:00:00.000Z",
};

describe("ReconciliationCard — render guard", () => {
  it("renders nothing when fewer than 2 options are supplied", () => {
    const { container } = render(
      <ReconciliationCard workspaceId="ws-1" anchorFactId="fact-A" options={[optA]} />
    );
    expect(container.innerHTML).toBe("");
  });
});

describe("ReconciliationCard — content", () => {
  it("renders header text 'Disagreement detected'", () => {
    render(<ReconciliationCard workspaceId="ws-1" anchorFactId="fact-A" options={[optA, optB]} />);
    expect(screen.getByTestId("reconciliation-card-header").textContent).toBe(
      "Disagreement detected"
    );
  });

  it("renders one card per option (side-by-side)", () => {
    render(<ReconciliationCard workspaceId="ws-1" anchorFactId="fact-A" options={[optA, optB]} />);
    const opts = screen.getAllByTestId("reconciliation-option");
    expect(opts).toHaveLength(2);
    expect(opts[0].getAttribute("data-fact-id")).toBe("fact-A");
    expect(opts[1].getAttribute("data-fact-id")).toBe("fact-B");
  });

  it("shows the [Average] action only when onComputeAverage is supplied", () => {
    const { rerender } = render(
      <ReconciliationCard workspaceId="ws-1" anchorFactId="fact-A" options={[optA, optB]} />
    );
    expect(screen.queryByTestId("reconciliation-average")).toBeNull();

    rerender(
      <ReconciliationCard
        workspaceId="ws-1"
        anchorFactId="fact-A"
        options={[optA, optB]}
        onComputeAverage={() => ({ claim: { value: 11_500_000_000 }, confidence: "low" })}
      />
    );
    expect(screen.queryByTestId("reconciliation-average")).not.toBeNull();
  });

  it("renders the Δ delta line when claims have numeric values", () => {
    render(<ReconciliationCard workspaceId="ws-1" anchorFactId="fact-A" options={[optA, optB]} />);
    // 9B → 14B = (14-9)/9 ≈ 55.56% → rounds to 56%
    expect(screen.getByTestId("reconciliation-delta").textContent).toMatch(/56%/);
  });

  it("hides the Δ delta line when claims are non-numeric", () => {
    const qualA: ReconciliationOption = {
      ...optA,
      claim: { strength: "Strong brand recognition" },
    };
    const qualB: ReconciliationOption = {
      ...optB,
      claim: { strength: "Established channel partnerships" },
    };
    render(
      <ReconciliationCard workspaceId="ws-1" anchorFactId="fact-A" options={[qualA, qualB]} />
    );
    expect(screen.queryByTestId("reconciliation-delta")).toBeNull();
  });
});

describe("ReconciliationCard — pick option flow", () => {
  it("POSTs the option's claim + confidence + sourceId on click", async () => {
    apiFetchMock.mockResolvedValue(newFactResponse);
    const onResolved = vi.fn();
    render(
      <ReconciliationCard
        workspaceId="ws-1"
        anchorFactId="fact-A"
        options={[optA, optB]}
        onResolved={onResolved}
      />
    );

    const buttons = screen.getAllByTestId("reconciliation-pick-option");
    fireEvent.click(buttons[0]);

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledTimes(1);
    });
    const [path, opts] = apiFetchMock.mock.calls[0]!;
    expect(path).toBe("/workspaces/ws-1/facts/fact-A/reconcile");
    const body = JSON.parse((opts as { body: string }).body);
    expect(body.claim).toEqual(optA.claim);
    expect(body.confidence).toBe("med");
    expect(body.sourceId).toBe("src-reuters");
    expect(onResolved).toHaveBeenCalledWith(newFactResponse);
  });

  it("collapses to a badge after a successful resolve", async () => {
    apiFetchMock.mockResolvedValue(newFactResponse);
    render(<ReconciliationCard workspaceId="ws-1" anchorFactId="fact-A" options={[optA, optB]} />);
    const buttons = screen.getAllByTestId("reconciliation-pick-option");
    fireEvent.click(buttons[0]);
    await waitFor(() => {
      expect(screen.queryByTestId("reconciliation-card")).toBeNull();
      expect(screen.getByTestId("reconciliation-badge")).toBeTruthy();
    });
  });

  it("expands back to the card when the badge is clicked", async () => {
    apiFetchMock.mockResolvedValue(newFactResponse);
    render(<ReconciliationCard workspaceId="ws-1" anchorFactId="fact-A" options={[optA, optB]} />);
    fireEvent.click(screen.getAllByTestId("reconciliation-pick-option")[0]);
    await waitFor(() => screen.getByTestId("reconciliation-badge"));

    fireEvent.click(screen.getByTestId("reconciliation-badge"));
    expect(screen.getByTestId("reconciliation-card")).toBeTruthy();
  });
});

describe("ReconciliationCard — Average flow", () => {
  it("calls onComputeAverage + POSTs the result with sourceId=null", async () => {
    apiFetchMock.mockResolvedValue(newFactResponse);
    const onComputeAverage = vi.fn().mockReturnValue({
      claim: { value: 11_500_000_000, currency: "USD" },
      confidence: "low",
    });
    render(
      <ReconciliationCard
        workspaceId="ws-1"
        anchorFactId="fact-A"
        options={[optA, optB]}
        onComputeAverage={onComputeAverage}
      />
    );

    fireEvent.click(screen.getByTestId("reconciliation-average"));

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalled();
    });
    expect(onComputeAverage).toHaveBeenCalledWith([optA, optB]);
    const body = JSON.parse(apiFetchMock.mock.calls[0]![1].body);
    expect(body.claim).toEqual({ value: 11_500_000_000, currency: "USD" });
    expect(body.sourceId).toBeNull();
    expect(body.note).toMatch(/Average/);
  });
});

describe("ReconciliationCard — Override flow", () => {
  it("disables the override button until the analyst types a value", () => {
    render(<ReconciliationCard workspaceId="ws-1" anchorFactId="fact-A" options={[optA, optB]} />);
    const submit = screen.getByTestId("reconciliation-override-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });

  it("POSTs the typed value with sourceId=null + the rationale note", async () => {
    apiFetchMock.mockResolvedValue(newFactResponse);
    render(<ReconciliationCard workspaceId="ws-1" anchorFactId="fact-A" options={[optA, optB]} />);
    fireEvent.change(screen.getByTestId("reconciliation-override-claim"), {
      target: { value: '{"value": 12000000000, "currency": "USD"}' },
    });
    fireEvent.change(screen.getByTestId("reconciliation-override-note"), {
      target: { value: "Used Q1 board pack figures" },
    });
    fireEvent.click(screen.getByTestId("reconciliation-override-submit"));

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalled();
    });
    const body = JSON.parse(apiFetchMock.mock.calls[0]![1].body);
    expect(body.claim).toEqual({ value: 12_000_000_000, currency: "USD" });
    expect(body.sourceId).toBeNull();
    expect(body.confidence).toBe("low"); // override defaults to low confidence
    expect(body.note).toBe("Used Q1 board pack figures");
  });

  it("falls back to raw string when the override input isn't valid JSON", async () => {
    apiFetchMock.mockResolvedValue(newFactResponse);
    render(<ReconciliationCard workspaceId="ws-1" anchorFactId="fact-A" options={[optA, optB]} />);
    fireEvent.change(screen.getByTestId("reconciliation-override-claim"), {
      target: { value: "Strong revenue growth" },
    });
    fireEvent.click(screen.getByTestId("reconciliation-override-submit"));

    await waitFor(() => expect(apiFetchMock).toHaveBeenCalled());
    const body = JSON.parse(apiFetchMock.mock.calls[0]![1].body);
    expect(body.claim).toBe("Strong revenue growth");
  });
});

describe("ReconciliationCard — error path", () => {
  it("surfaces the server error message on POST failure", async () => {
    apiFetchMock.mockRejectedValue(new Error("fact_validation_failed: market.tam …"));
    render(<ReconciliationCard workspaceId="ws-1" anchorFactId="fact-A" options={[optA, optB]} />);
    fireEvent.click(screen.getAllByTestId("reconciliation-pick-option")[0]);
    await waitFor(() => {
      expect(screen.getByTestId("reconciliation-error").textContent).toMatch(
        /fact_validation_failed/
      );
    });
    // Card stays expanded on error so the analyst can re-try
    expect(screen.queryByTestId("reconciliation-card")).toBeTruthy();
  });
});
