/**
 * MO-3 — the chat shell around one research turn (stub DB, scripted turn). Checks what the web consumes: the event
 * sequence, sources and citation chips with trust labels, the errored and paused paths, and that the turn is handed
 * the right model and question.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  collectSse,
  createHarness,
  newSessionId,
  type Harness,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";

describe("Moe run — research turn through the chat shell", () => {
  const turn = fakeTurn({
    answer:
      "BEVs reached 18% of new-car sales in 2024 [S1.1].\n\n| Year | Share |\n|---|---|\n| 2024 | 18% [S1.1] |",
  });
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness({ orchestrator: { runTurn: turn } });
  });
  afterAll(async () => {
    await harness.close();
  });

  it("streams activity, sources, text with chips and labels, then completes", async () => {
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        prompt: "What was EV market share in 2024?",
        sessionId: newSessionId(),
      })
    );
    const types = events.map((e) => e.type);
    expect(types[0]).toBe("run:started");
    expect(types.at(-1)).toBe("run:completed");
    expect(types).toContain("activity");

    const sourcesEvent = events.find(
      (e) => e.type === "tool_call:completed" && e.name === "web_search"
    );
    expect(
      (sourcesEvent?.output as { sources: { source_id: string; url: string }[] }).sources
    ).toEqual([expect.objectContaining({ source_id: "s1", url: "https://example.com/ev-2024" })]);

    const cites = events.filter((e) => e.type === "tool_call:completed" && e.name === "cite");
    // One chip in the prose, one after the table.
    expect(cites).toHaveLength(2);
    expect(cites[0]?.output).toEqual({ cited_source_ids: ["s1"] });

    const text = events
      .filter((e) => e.type === "text")
      .map((e) => e.content as string)
      .join("");
    expect(text).not.toMatch(/\[S\d/);
    expect(text).toContain("| 2024 | 18% |");

    const labels = events.find((e) => e.type === "citations:labeled");
    expect((labels?.labels as { label: string }[]).map((l) => l.label)).toEqual([
      "grounded",
      "grounded",
    ]);

    const completed = events.at(-1) as unknown as { stopReason: string; sources: unknown[] };
    expect(completed.stopReason).toBe("end_turn");
    expect(completed.sources).toHaveLength(1);

    // The turn got the analyst's question at standard depth, with no history on a fresh chat.
    expect(turn.calls[0]?.question).toBe("What was EV market share in 2024?");
    expect(turn.calls[0]?.depth).toBe("standard");
    // Failed claims are labelled, never rewritten (see orchestrator.ts).
    expect(turn.calls[0]?.rewrite).toBe(false);
    expect(turn.calls[0]?.history).toEqual([]);
  });

  it("keeps the turn's calculation results on the run summary, which filing reads (wave 1.2 A1)", async () => {
    const calcTurn = fakeTurn({
      answer: "That is INR 2,21,509 crore [S1.1, C1].",
      calcs: [
        {
          expression: "23.28 * 95.15",
          result: "2,215.1",
          label: "market in rupees",
          unit: "INR billion",
          converted: "221,509.2 INR crore",
        },
      ],
    });
    const h = await createHarness({ orchestrator: { runTurn: calcTurn } });
    try {
      const events = await collectSse(
        h.injectSseStream(`/workspaces/${h.fixtures.workspaceId}/moe/run`, {
          prompt: "How big is it in INR crore?",
          sessionId: newSessionId(),
        })
      );
      // The summary is saved on the answer as it is sent (persistAssistantTurn, then run:summary).
      const summary = events.find((e) => e.type === "run:summary") as unknown as {
        calcs?: string[];
      };
      expect(summary.calcs).toEqual(["2,215.1 INR billion = 221,509.2 INR crore"]);
    } finally {
      await h.close();
    }
  });

  it("hands attached images to the turn and shows the image it read as a source chip", async () => {
    const imageTurn = fakeTurn({ answer: "EVs were 18% of sales in 2024 [I1.1]." });
    const h = await createHarness({ orchestrator: { runTurn: imageTurn } });
    try {
      const events = await collectSse(
        h.injectSseStream(`/workspaces/${h.fixtures.workspaceId}/moe/run`, {
          prompt: "What is in this chart?",
          sessionId: newSessionId(),
          attachments: [{ mediaType: "image/png", dataBase64: "iVBORw0KGgo=" }],
        })
      );
      // No 422: the run starts and completes.
      expect(events[0]?.type).toBe("run:started");
      expect(events.at(-1)?.type).toBe("run:completed");

      // The turn gets the image bytes with a stable attachment address for this message.
      const images = imageTurn.calls[0]?.images ?? [];
      expect(images).toHaveLength(1);
      expect(images[0]).toMatchObject({ mediaType: "image/png", dataBase64: "iVBORw0KGgo=" });
      expect(images[0]?.url).toMatch(/^attachment:\/\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/1$/);

      // The image it read is a session source, and the answer's [I1.1] is a chip on it.
      const sourcesEvent = events.find(
        (e) => e.type === "tool_call:completed" && e.name === "web_search"
      );
      const sources = (
        sourcesEvent?.output as { sources: { source_id: string; url: string; title: string }[] }
      ).sources;
      const image = sources.find((s) => s.url === images[0]?.url);
      expect(image).toMatchObject({ title: "Image 1: Bar chart of EV share" });
      const cites = events.filter((e) => e.type === "tool_call:completed" && e.name === "cite");
      expect(cites[0]?.output).toEqual({ cited_source_ids: [image?.source_id] });
    } finally {
      await h.close();
    }
  });

  it("hands the scoped document and attached files to the turn, once each and in order", async () => {
    const fileTurn = fakeTurn();
    const h = await createHarness({ orchestrator: { runTurn: fileTurn } });
    const a = "00000000-0000-4000-8000-00000000f001";
    const b = "00000000-0000-4000-8000-00000000f002";
    try {
      const events = await collectSse(
        h.injectSseStream(`/workspaces/${h.fixtures.workspaceId}/moe/run`, {
          prompt: "Compare these",
          sessionId: newSessionId(),
          triggerDocumentId: a,
          documentIds: [b, a],
        })
      );
      expect(events.at(-1)?.type).toBe("run:completed");
      // The stub database holds no documents in this workspace, so each reads as not found — said plainly, with
      // no name, rather than guessed at.
      expect(fileTurn.calls[0]?.files).toEqual([
        {
          name: "An attached file",
          reading: { ok: false, reason: "Moe couldn't find this file in this workspace." },
        },
        {
          name: "An attached file",
          reading: { ok: false, reason: "Moe couldn't find this file in this workspace." },
        },
      ]);
    } finally {
      await h.close();
    }
  });

  it("turns citations to an attached file into chips on a session source that opens the document", async () => {
    const documentId = "00000000-0000-4000-8000-00000000f0d1";
    const fileTurn = fakeTurn({
      files: [
        {
          name: "Q3 memo.pdf",
          documentId,
          passages: ["Page 1: India revenue was $1.2 billion in FY2025."],
        },
      ],
      answer: "India revenue was $1.2 billion in FY2025 [F1.1].",
    });
    const h = await createHarness({ orchestrator: { runTurn: fileTurn } });
    try {
      const events = await collectSse(
        h.injectSseStream(`/workspaces/${h.fixtures.workspaceId}/moe/run`, {
          prompt: "What was India revenue?",
          sessionId: newSessionId(),
          documentIds: [documentId],
        })
      );
      expect(events.at(-1)?.type).toBe("run:completed");
      const sourcesEvent = events.find(
        (e) => e.type === "tool_call:completed" && e.name === "web_search"
      );
      const sources = (
        sourcesEvent?.output as {
          sources: { source_id: string; url: string; title: string; excerpt: string }[];
        }
      ).sources;
      const file = sources.find((s) => s.url === `document://${documentId}`);
      expect(file).toMatchObject({
        title: "Q3 memo.pdf",
        excerpt: "Page 1: India revenue was $1.2 billion in FY2025.",
      });
      // The answer's [F1.1] is a cite segment on that source, with the checker's label.
      const cites = events.filter((e) => e.type === "tool_call:completed" && e.name === "cite");
      expect(cites).toHaveLength(1);
      expect(cites[0]?.output).toEqual({ cited_source_ids: [file?.source_id] });
      const labels = events.find((e) => e.type === "citations:labeled");
      expect((labels?.labels as { label: string }[]).map((l) => l.label)).toEqual(["grounded"]);
    } finally {
      await h.close();
    }
  });

  it("refuses more than five attached files", async () => {
    const ids = Array.from({ length: 6 }, (_, i) => `00000000-0000-4000-8000-00000000f10${i}`);
    await expect(
      collectSse(
        harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
          prompt: "Too many",
          sessionId: newSessionId(),
          documentIds: ids,
        })
      )
    ).rejects.toThrow(/400/);
  });

  it("refuses custom-agent runs while agents are paused", async () => {
    await expect(
      collectSse(
        harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
          prompt: "Hello",
          agentId: "00000000-0000-4000-8000-000000000001",
        })
      )
    ).rejects.toThrow(/agents_paused/);
  });
});

describe("Moe run — a failed research turn", () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness({
      orchestrator: {
        runTurn: fakeTurn({ error: new Error("row-level security policy violation on moe_runs") }),
      },
    });
  });
  afterAll(async () => {
    await harness.close();
  });

  it("ends with run:errored and never shows internal error text", async () => {
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        prompt: "Anything",
        sessionId: newSessionId(),
      })
    );
    const last = events.at(-1) as { type: string; error: string };
    expect(last.type).toBe("run:errored");
    expect(last.error).not.toMatch(/row-level security/i);
  });
});
