// @vitest-environment jsdom
/**
 * H5: the receipt under an answer is read from the turn's `moe_receipt` record (live frame or saved tool call), and
 * shows the lines code wrote: the canvas line, blocks not made, a stopped turn's line. Other kinds have their own view.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { RECEIPT_CALL, RECEIPT_WORDS_DEFAULT, type TurnReceipt } from "@simplesurface/shared";
import { MoeReceipt, readStoppedReceipt, receiptFromToolCalls } from "../moe-receipt";
import { useMoeCanvasChanges } from "@/lib/moe-canvas-changes";

const receipt = (
  lines: TurnReceipt["lines"],
  ended: TurnReceipt["ended"] = "answered"
): TurnReceipt => ({
  ended,
  lines,
  words: RECEIPT_WORDS_DEFAULT,
});

afterEach(() => {
  cleanup();
  useMoeCanvasChanges.setState({ batches: {} });
});

describe("the receipt under an answer (H5)", () => {
  it("is read back from the saved record, the last one winning, and ignores anything else", () => {
    const saved = [
      { name: "moe_ledger", output: { ended: "answered", entries: [] } },
      {
        name: RECEIPT_CALL,
        output: receipt([{ kind: "canvas", text: "Placed on the canvas: table" }]),
      },
      {
        name: RECEIPT_CALL,
        output: receipt([{ kind: "canvas", text: "Placed on the canvas: table, chart" }]),
      },
    ];
    expect(receiptFromToolCalls(saved)?.lines[0]?.text).toBe("Placed on the canvas: table, chart");
    expect(receiptFromToolCalls([{ name: RECEIPT_CALL, output: { ended: "nope" } }])).toBeNull();
    expect(receiptFromToolCalls(undefined)).toBeNull();
  });

  it("shows the canvas line and the blocks not made, in the words it carries, and not the other kinds", () => {
    render(
      <MoeReceipt
        receipt={receipt([
          { kind: "canvas", text: "On your board now: note" },
          { kind: "canvas_skipped", text: "Not changed on the canvas: table" },
          { kind: "picture_drawn", text: "Drew a picture" },
          { kind: "filed", text: "Added to the simpledoc" },
        ])}
      />
    );
    expect(screen.getByTestId("moe-receipt-canvas").textContent).toBe("On your board now: note");
    expect(screen.getByTestId("moe-receipt-canvas_skipped").textContent).toBe(
      "Not changed on the canvas: table"
    );
    expect(screen.queryByText("Drew a picture")).toBeNull();
    expect(screen.queryByText("Added to the simpledoc")).toBeNull();
  });

  it("a stopped turn shows its own line, which already says what landed", () => {
    render(
      <MoeReceipt
        receipt={receipt(
          [
            { kind: "stopped", text: "Stopped. Done before the stop: Placed on the canvas: table" },
            { kind: "canvas", text: "Placed on the canvas: table" },
          ],
          "stopped"
        )}
      />
    );
    expect(screen.getByTestId("moe-receipt-stopped").textContent).toContain("Done before the stop");
    expect(screen.queryByTestId("moe-receipt-canvas")).toBeNull();
  });

  it("puts Keep · Undo beside the canvas line while the answer's changes can be undone", () => {
    useMoeCanvasChanges.setState({
      batches: {
        "run-1:4": {
          workspaceId: "ws",
          before: [],
          placed: ["c1"],
          applied: 0,
          skipped: 0,
          state: "open",
        },
      },
    });
    render(
      <MoeReceipt
        receipt={receipt([{ kind: "canvas", text: "Placed on the canvas: chart" }])}
        canvasChangeKey="run-1:4"
      />
    );
    expect(screen.getByTestId("moe-canvas-changes").textContent).toContain(
      "Placed on the canvas: chart"
    );
    expect(screen.getByTestId("moe-canvas-changes-undo")).toBeTruthy();
  });

  it("shows nothing without a receipt", () => {
    const { container } = render(<MoeReceipt receipt={null} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("a stopped turn's receipt, read after the Stop (H7)", () => {
  const stopped = receipt(
    [{ kind: "stopped", text: "Stopped. Done before the stop: Placed on the canvas: 2 notes" }],
    "stopped"
  );
  const row = (seq: number, role: string, output?: TurnReceipt) => ({
    role,
    sequence_num: seq,
    tool_calls: output ? [{ name: RECEIPT_CALL, output }] : [],
  });

  it("waits until the newest saved row is the stopped turn's answer with its receipt", async () => {
    const reads = [
      { messages: [row(1, "user")] },
      { messages: [row(1, "user"), row(2, "assistant", receipt([], "answered"))] },
      { messages: [row(2, "assistant", stopped), row(1, "user")] },
    ];
    let n = 0;
    const got = await readStoppedReceipt(async () => reads[Math.min(n++, 2)]!, {
      wanted: () => true,
      everyMs: 1,
    });
    expect(n).toBe(3);
    expect(got?.lines[0]?.text).toBe(
      "Stopped. Done before the stop: Placed on the canvas: 2 notes"
    );
  });

  it("never takes an earlier turn's stopped receipt, and gives up", async () => {
    const thread = { messages: [row(1, "assistant", stopped), row(2, "user")] };
    const got = await readStoppedReceipt(async () => thread, {
      wanted: () => true,
      tries: 3,
      everyMs: 1,
    });
    expect(got).toBeNull();
  });

  it("stops reading once the chat no longer shows that turn, and a failed read is tried again", async () => {
    let n = 0;
    const read = async () => {
      n++;
      throw new Error("offline");
    };
    let wanted = true;
    const p = readStoppedReceipt(read, { wanted: () => wanted, tries: 50, everyMs: 1 });
    await new Promise((r) => setTimeout(r, 20));
    wanted = false;
    expect(await p).toBeNull();
    expect(n).toBeGreaterThan(1);
    expect(n).toBeLessThan(50);
  });
});
