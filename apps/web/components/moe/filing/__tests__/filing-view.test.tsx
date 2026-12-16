// @vitest-environment jsdom

/**
 * Release #73 — the lead line under an answer (contract §2): the filed line and at most one nudge; the 0–3 next
 * questions directly under the answer, written by Moe with it (§8.1); and when Moe asks (a clash, an off-plan
 * detour) the question and its answers, as links, and nothing else under the turn.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Filing, Nudge } from "@simplesurface/shared";
import { FilingView, NextQuestions, nextSteps, type FilingHandlers } from "../filing-view";
import { filingFromToolCalls, restoredFilingState } from "../restore";
import type { FilingState } from "../types";
import { useDocumentStore } from "@/lib/document-store";

const DOC = "11111111-1111-4111-8111-111111111111";
const SHEET = "33333333-3333-4333-8333-333333333333";

function filing(over: Partial<Filing> = {}): Filing {
  return {
    id: "f1",
    threadId: "r1",
    documentId: DOC,
    documentTitle: "Private-label coffee pods, Germany",
    createdReport: false,
    versionId: null,
    entries: [
      { changeId: "c1", where: "2 · Suppliers", sid: "s2", kind: "added_to_part", what: "table" },
    ],
    question: null,
    offPlan: null,
    next: [],
    notFiled: null,
    undone: false,
    costUsd: 0,
    createdAt: "2026-10-08T10:09:00.000Z",
    ...over,
  };
}

function filed(
  f: Filing,
  over: Partial<Extract<FilingState, { kind: "filed" }>> = {}
): FilingState {
  return { kind: "filed", key: "k1", filing: f, ...over };
}

function handlers(): FilingHandlers {
  return {
    onShow: vi.fn(),
    onUndo: vi.fn(),
    onRetry: vi.fn(),
    onAnswerQuestion: vi.fn(),
    onAnswerOffPlan: vi.fn(),
    onAddAsPart: vi.fn(),
    onPickNext: vi.fn(),
    onNudgeLink: vi.fn(),
  };
}

const useFile: Nudge = {
  kind: "use_file",
  text: "Your Euromonitor sheet has pod prices by brand for 2023–2025; want me to use it for part 3?",
  subject: SHEET,
  composer: {
    mentionDocumentId: SHEET,
    text: "Use the pod prices by brand, 2023–2025, for 3 · Pricing.",
  },
  format: null,
};

const oldNudge: Nudge = {
  kind: "make_file",
  text: "Five of six parts have material, 1,100 words. Enough for slides, about 20¢.",
  subject: "pptx",
  composer: null,
  format: "pptx",
};

beforeEach(() => {
  useDocumentStore.setState({
    docsById: { [SHEET]: { id: SHEET, title: "Euromonitor coffee pods DE 2025.xlsx" } },
  } as unknown as Partial<ReturnType<typeof useDocumentStore.getState>>);
});
afterEach(() => cleanup());

describe("FilingView — what the filing left out", () => {
  it("shows each plain note under the filed line", () => {
    render(
      <FilingView
        state={filed(
          filing({
            notes: [
              "I left out 1 sentence: its figure had no source.",
              "I didn't add 1 change: that part changed while Moe was writing.",
            ],
          })
        )}
        handlers={handlers()}
      />
    );
    const notes = screen.getAllByTestId("moe-filing-note").map((n) => n.textContent);
    expect(notes).toEqual([
      "I left out 1 sentence: its figure had no source.",
      "I didn't add 1 change: that part changed while Moe was writing.",
    ]);
  });

  it("shows no note line when the filing has none", () => {
    render(<FilingView state={filed(filing())} handlers={handlers()} />);
    expect(screen.queryByTestId("moe-filing-note")).toBeNull();
  });
});

// 5 Dec walk, run 2: Moe filed into a simpledoc of the workspace that was not the one open, and the line named only
// the part.
describe("FilingView — which simpledoc it went into", () => {
  it("a simpledoc that is not the one in front of the analyst is named", () => {
    useDocumentStore.setState({ activeDocumentId: "22222222-2222-4222-8222-222222222222" });
    render(<FilingView state={filed(filing())} handlers={handlers()} />);
    expect(screen.getByTestId("moe-filed-doc").textContent).toBe(
      "in “Private-label coffee pods, Germany”"
    );
    expect(screen.getByTestId("moe-filed-line").textContent).toContain(
      "Added table to Suppliers·in “Private-label coffee pods, Germany”"
    );
  });

  it("the one in front of the analyst is not named again, nor any when none is open", () => {
    useDocumentStore.setState({ activeDocumentId: DOC });
    render(<FilingView state={filed(filing())} handlers={handlers()} />);
    expect(screen.queryByTestId("moe-filed-doc")).toBeNull();
    cleanup();
    useDocumentStore.setState({ activeDocumentId: null });
    render(<FilingView state={filed(filing())} handlers={handlers()} />);
    expect(screen.queryByTestId("moe-filed-doc")).toBeNull();
  });
});

describe("FilingView — what the filing cost (money M1)", () => {
  it("a metered account: the filed line says the amount", () => {
    render(
      <FilingView state={filed(filing({ priceUsd: 0.031, charged: true }))} handlers={handlers()} />
    );
    expect(screen.getByTestId("moe-filing-cost").textContent).toBe("3¢");
    expect(screen.getByTestId("moe-filed-line").textContent).toContain("3¢");
  });

  it("an account never charged: what it would have cost, and not charged", () => {
    render(
      <FilingView
        state={filed(filing({ priceUsd: 0.031, charged: false }))}
        handlers={handlers()}
      />
    );
    expect(screen.getByTestId("moe-filing-cost").textContent).toBe("3¢ · not charged");
  });

  it("one line for the turn: its filings' amounts together", () => {
    render(
      <FilingView
        state={filed(filing({ priceUsd: 0.02, charged: true }), {
          earlier: [filing({ id: "f0", priceUsd: 0.03, charged: true })],
        })}
        handlers={handlers()}
      />
    );
    expect(screen.getByTestId("moe-filing-cost").textContent).toBe("5¢");
  });

  it("a filing that put nothing in still says what it cost", () => {
    render(
      <FilingView
        state={filed(
          filing({
            entries: [],
            notFiled: "Moe couldn't work out where this goes. Try again.",
            priceUsd: 0.01,
            charged: true,
          })
        )}
        handlers={handlers()}
      />
    );
    expect(screen.getByTestId("moe-filing-notfiled").textContent).toContain("1¢");
  });

  it("nothing when it cost nothing, or on a filing stored before the amount was kept", () => {
    render(<FilingView state={filed(filing())} handlers={handlers()} />);
    expect(screen.queryByTestId("moe-filing-cost")).toBeNull();
  });
});

describe("FilingView — answer, filed", () => {
  it("names the part once when what was added is the part's own name", () => {
    render(
      <FilingView
        state={filed(
          filing({
            entries: [
              {
                changeId: "c1",
                where: "3 · Market size",
                sid: "s3",
                kind: "added_to_part",
                what: "market size",
              },
            ],
          })
        )}
        handlers={handlers()}
      />
    );
    expect(screen.getByTestId("moe-filed-line").textContent).toBe("Added to Market size·Show·Undo");
  });

  it("is one lead line: Added table to … · Show · Undo", () => {
    const h = handlers();
    render(<FilingView state={filed(filing())} handlers={h} />);
    expect(screen.getByTestId("moe-filed-line").textContent).toBe(
      "Added table to Suppliers·Show·Undo"
    );
    fireEvent.click(screen.getByTestId("moe-filed-show"));
    expect(h.onShow).toHaveBeenCalledWith(expect.objectContaining({ id: "f1" }), "s2");
    fireEvent.click(screen.getByTestId("moe-filed-undo"));
    expect(h.onUndo).toHaveBeenCalledWith("k1");
  });

  it("shows at most one nudge: a file nudge is its sentence and one link", () => {
    const h = handlers();
    render(<FilingView state={filed(filing({ nudge: useFile }))} handlers={h} />);
    const nudge = screen.getByTestId("moe-nudge");
    expect(nudge.getAttribute("data-kind")).toBe("use_file");
    expect(screen.getByTestId("moe-nudge-text").textContent).toBe(useFile.text);
    expect(screen.getByTestId("moe-nudge-link").textContent).toBe(
      "Use Euromonitor coffee pods DE 2025.xlsx"
    );
    expect(nudge.querySelectorAll("button")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("moe-nudge-link"));
    expect(h.onNudgeLink).toHaveBeenCalledWith("k1");
    expect(screen.getAllByTestId("moe-nudge")).toHaveLength(1);
  });

  it("an answer with nothing filed and no nudge shows nothing at all (its next questions sit under the answer)", () => {
    const { container } = render(
      <FilingView state={filed(filing({ entries: [], next: ["Q?"] }))} handlers={handlers()} />
    );
    expect(container.textContent).toBe("");
  });
});

describe("NextQuestions — under the answer", () => {
  it("are chips in body size, in one wrapping row, that send their question on click", () => {
    const h = handlers();
    render(
      <NextQuestions
        state={filed(
          filing({
            next: [
              "What do the RFI responses say about minimum order quantities?",
              "How do Aldi and Lidl price their own pods against Nespresso?",
            ],
          })
        )}
        handlers={h}
      />
    );
    const next = screen.getByTestId("moe-filing-next");
    expect(next.className).toContain("text-[13px]");
    // A quiet heading, so the links never read as Moe asking the analyst.
    const heading = screen.getByTestId("moe-filing-next-heading");
    expect(heading.textContent).toBe("Next steps");
    expect(heading.className).toContain("text-[12px]");
    expect(heading.className).toContain("text-ink-light");
    // One row that wraps; each chip is a real button (keyboard reachable) that never outgrows the row on a phone.
    const first = screen.getByTestId("moe-filing-next-0");
    expect(first.parentElement!.className).toContain("flex-wrap");
    expect(first.tagName).toBe("BUTTON");
    expect(first.getAttribute("type")).toBe("button");
    expect(first.className).toContain("max-w-full");
    expect(first.className).toContain("focus-visible:ring-2");
    expect(next.getAttribute("role")).toBe("group");
    expect(next.getAttribute("aria-label")).toBe("Next steps");
    fireEvent.click(screen.getByTestId("moe-filing-next-1"));
    expect(h.onPickNext).toHaveBeenCalledWith(
      "How do Aldi and Lidl price their own pods against Nespresso?"
    );
    expect(screen.getByTestId("moe-filing-next-1").getAttribute("title")).toBe("Ask this");
    expect(screen.queryByTestId("moe-filing-next-other")).toBeNull();
    expect(next.textContent).not.toContain("Other questions");
  });

  describe("the make step (20 Nov)", () => {
    const Q1 = "Compare India's 24.5 GW with Germany's 2025 installs";
    const Q2 = "What would have to be true for India to miss 30 GW in 2026?";
    const answerNext = (make: { kind: "simpledoc" | "deck" | "spreadsheet"; text: string }) => ({
      key: "nx-1",
      messageId: "m1",
      next: [Q1, Q2],
      make,
    });

    it("order: go deeper, then the make step, then the check", () => {
      expect(nextSteps([Q1, Q2], { kind: "deck", text: "Make a deck" }, true)).toEqual([
        { text: Q1 },
        { text: "Make a deck", make: "deck" },
        { text: Q2 },
      ]);
      expect(nextSteps([], { kind: "deck", text: "Make a deck" }, true)).toEqual([
        { text: "Make a deck", make: "deck" },
      ]);
      expect(nextSteps([Q1], null, true)).toEqual([{ text: Q1 }]);
    });

    it("a deck or spreadsheet step sends its words, like a question: Moe answers with the card", () => {
      const h = handlers();
      const deck = "Make a 6-slide deck on India's 2025 solar build-out";
      render(
        <NextQuestions
          state={undefined}
          answerNext={answerNext({ kind: "deck", text: deck })}
          handlers={h}
        />
      );
      const chip = screen.getByTestId("moe-filing-next-1");
      expect(chip.getAttribute("data-make")).toBe("deck");
      expect(chip.getAttribute("title")).toBe("Ask Moe for this deck");
      expect(chip.textContent).toBe(deck);
      fireEvent.click(chip);
      expect(h.onPickNext).toHaveBeenCalledWith(deck);
      expect(screen.getByTestId("moe-filing-next-2").textContent).toBe(Q2);
    });

    it("the simpledoc step does what Add to simpledoc does, and sends nothing", () => {
      const h = handlers();
      const add = vi.fn();
      render(
        <NextQuestions
          state={undefined}
          answerNext={answerNext({
            kind: "simpledoc",
            text: "Add the 24.5 GW finding to the simpledoc",
          })}
          handlers={h}
          onAddToSimpledoc={add}
        />
      );
      const chip = screen.getByTestId("moe-filing-next-1");
      expect(chip.getAttribute("data-make")).toBe("simpledoc");
      fireEvent.click(chip);
      expect(add).toHaveBeenCalledTimes(1);
      expect(h.onPickNext).not.toHaveBeenCalled();
    });

    it("the simpledoc step is not shown when the answer can't be added now (already in, or on its way)", () => {
      render(
        <NextQuestions
          state={undefined}
          answerNext={answerNext({
            kind: "simpledoc",
            text: "Add the 24.5 GW finding to the simpledoc",
          })}
          handlers={handlers()}
        />
      );
      expect(screen.getByTestId("moe-filing-next").textContent).toBe(`Next steps${Q1}${Q2}`);
      expect(document.querySelector("[data-make]")).toBeNull();
    });
  });

  it("shows nothing while Moe asks, after an undo, or with no questions", () => {
    const asking = filing({
      next: ["Q?"],
      offPlan: { text: "Off plan.", suggestedTitle: "X", nextPart: null, answer: null },
    });
    const { container, rerender } = render(
      <NextQuestions state={filed(asking)} handlers={handlers()} />
    );
    expect(container.textContent).toBe("");
    rerender(
      <NextQuestions state={filed(filing({ next: ["Q?"], undone: true }))} handlers={handlers()} />
    );
    expect(container.textContent).toBe("");
    rerender(<NextQuestions state={filed(filing())} handlers={handlers()} />);
    expect(container.textContent).toBe("");
  });

  it("under an answer no filing spoke for: the questions only, with no offer line", () => {
    render(
      <NextQuestions
        state={undefined}
        answerNext={{ key: "nx-1", messageId: "m1", next: ["Who sells most pods in Germany?"] }}
        handlers={handlers()}
      />
    );
    expect(screen.getByTestId("moe-filing-next").firstElementChild).toBe(
      screen.getByTestId("moe-filing-next-heading")
    );
    expect(screen.queryByTestId("moe-filing-next-ask")).toBeNull();
    expect(screen.getByTestId("moe-filing-next-heading").textContent).toBe("Next steps");
  });

  it("shows all three of Moe's next questions, and no Other questions button", () => {
    const h = handlers();
    render(
      <NextQuestions
        state={undefined}
        answerNext={{
          key: "nx-1",
          messageId: "m1",
          next: [
            "Who sells most pods in Germany?",
            "What do pods cost at Aldi?",
            "How fast is the own-label share growing?",
          ],
        }}
        handlers={h}
      />
    );
    expect(screen.getByTestId("moe-filing-next").textContent).toBe(
      "Next stepsWho sells most pods in Germany?What do pods cost at Aldi?How fast is the own-label share growing?"
    );
    expect(screen.queryByTestId("moe-filing-next-other")).toBeNull();
    fireEvent.click(screen.getByTestId("moe-filing-next-2"));
    expect(h.onPickNext).toHaveBeenCalledWith("How fast is the own-label share growing?");
  });

  it("the filing's own next questions win over the answer's", () => {
    render(
      <NextQuestions
        state={filed(filing({ next: ["From the filing?"] }))}
        answerNext={{ key: "nx-1", messageId: "m1", next: ["From the answer?"] }}
        handlers={handlers()}
      />
    );
    expect(screen.getByTestId("moe-filing-next-0").textContent).toBe("From the filing?");
    expect(screen.queryByText("From the answer?")).toBeNull();
  });
});

describe("FilingView — Moe asks: the question takes the turn, under what went in", () => {
  it("a clash shows the question and its three answers, under the filed line of what went in", () => {
    const h = handlers();
    render(
      <FilingView
        state={filed(
          filing({
            next: ["Should the grocer launch, and with which supplier?"],
            nudge: useFile,
            question: {
              changeId: "c9",
              text: "Your report says the market was €1.9B in 2025. Today's source says €2.1B for the same year. Which should the report use?",
              where: "1 · Market size",
              existing: { value: "€1.9B", cite: 1 },
              incoming: { value: "€2.1B", cite: 6 },
              answer: null,
            },
          })
        )}
        handlers={h}
      />
    );
    const q = screen.getByTestId("moe-filing-question");
    expect(q.querySelectorAll("button")).toHaveLength(3);
    expect(screen.getByTestId("moe-filing-question-incoming").textContent).toBe(
      "€2.1B, the newer figure"
    );
    // What the same filing put in is never hidden by the question (#97).
    expect(screen.getByTestId("moe-filed-line").textContent).toContain("Added table to Suppliers");
    expect(screen.queryByTestId("moe-filing-next")).toBeNull();
    expect(screen.queryByTestId("moe-nudge")).toBeNull();
    fireEvent.click(screen.getByTestId("moe-filing-question-both"));
    expect(h.onAnswerQuestion).toHaveBeenCalledWith("k1", "both");
  });

  it("an off-plan detour shows only its line and three answers", () => {
    render(
      <FilingView
        state={filed(
          filing({
            entries: [],
            next: ["Q?"],
            nudge: oldNudge,
            offPlan: {
              text: "Compostable pods aren't part of the simpledoc's plan yet.",
              suggestedTitle: "Compostable pods",
              nextPart: null,
              answer: null,
            },
          })
        )}
        handlers={handlers()}
      />
    );
    const off = screen.getByTestId("moe-filing-offplan");
    expect(off.textContent).toBe(
      "Compostable pods aren't part of the simpledoc's plan yet.Add it as a part·Keep it in the chat·Back to the simpledoc"
    );
    expect(screen.queryByTestId("moe-filing-next")).toBeNull();
    expect(screen.queryByTestId("moe-nudge")).toBeNull();
  });

  it("an off-plan question shows beside the parts the same filing made, empty ones named", () => {
    render(
      <FilingView
        state={filed(
          filing({
            entries: [
              {
                changeId: "c1",
                where: "1. Executive summary",
                sid: "a",
                kind: "new_part",
                what: "",
                empty: true,
              },
              {
                changeId: "c2",
                where: "2. Market definition",
                sid: "b",
                kind: "new_part",
                what: "",
              },
            ],
            offPlan: {
              text: "Market entry implications isn't part of the report's plan yet.",
              suggestedTitle: "Implications for market entry",
              nextPart: null,
              answer: null,
            },
          })
        )}
        handlers={handlers()}
      />
    );
    expect(screen.getByTestId("moe-filed-line").textContent).toBe(
      "Added 2 parts to the simpledoc: Executive summary, Market definition·Show·Undo"
    );
    expect(screen.getByTestId("moe-filing-offplan")).toBeTruthy();
  });

  it("once answered, says what was done first, then the filed line", () => {
    render(
      <FilingView
        state={filed(
          filing({
            entries: [
              {
                changeId: "e1",
                where: "4 · Economics",
                sid: "s4",
                kind: "added_to_part",
                what: "retailer margin",
              },
            ],
            question: {
              changeId: "c9",
              text: "…",
              where: "1 · Market size",
              existing: { value: "€1.9B", cite: 1 },
              incoming: { value: "€2.1B", cite: 6 },
              answer: "both",
            },
          })
        )}
        handlers={handlers()}
      />
    );
    const lead = screen.getByTestId("moe-filing");
    expect(lead.textContent).toBe(
      "Gave both figures in 1 · Market size, with dates.Added retailer margin to Economics·Show·Undo"
    );
  });
});

describe("FilingView — nudges Moe no longer sends", () => {
  it("shows nothing for an older stored make_file or report_reoffer nudge", () => {
    for (const kind of ["make_file", "report_reoffer"] as const) {
      const { unmount } = render(
        <FilingView state={filed(filing({ nudge: { ...oldNudge, kind } }))} handlers={handlers()} />
      );
      expect(screen.queryByTestId("moe-nudge")).toBeNull();
      unmount();
    }
  });
});

describe("FilingView — nothing went in", () => {
  it("says so with 'Add it as a part', and the button files it", () => {
    const h = handlers();
    render(
      <FilingView
        state={filed(
          filing({
            entries: [],
            notAdded: {
              text: "Not added: fits no part",
              suggestedTitle: "Implications for market entry",
              answer: null,
            },
          })
        )}
        handlers={h}
      />
    );
    expect(screen.getByTestId("moe-filing-notadded").textContent).toBe(
      "Not added: fits no part·Add it as a part"
    );
    fireEvent.click(screen.getByTestId("moe-filing-add-as-part"));
    expect(h.onAddAsPart).toHaveBeenCalledWith("k1");
  });

  it("a part that repeats the report says where", () => {
    render(
      <FilingView
        state={filed(
          filing({
            entries: [
              {
                changeId: "c8",
                where: "8. Implications for market entry",
                sid: "h",
                kind: "new_part",
                what: "",
                repeats: "part 3",
              },
            ],
          })
        )}
        handlers={handlers()}
      />
    );
    expect(screen.getByTestId("moe-filed-line").textContent).toBe(
      "Added to Implications for market entry·repeats part 3·Show·Undo"
    );
  });

  // R2b, staging 13 Nov: "Add that to the simpledoc" wrote Key numbers' three bullets back into it; code now leaves
  // them out, and the line says so.
  it("an addition to a part counts the lines the part already had, left out", () => {
    const line = (repeated: number) => {
      cleanup();
      render(
        <FilingView
          state={filed(
            filing({
              entries: [
                {
                  changeId: "c3",
                  where: "3 · Key numbers",
                  sid: "s3",
                  kind: "added_to_part",
                  what: "2025 installations vs 2028 target",
                  repeated,
                },
              ],
            })
          )}
          handlers={handlers()}
        />
      );
      return screen.getByTestId("moe-filed-line").textContent;
    };
    expect(line(3)).toBe(
      "Added 2025 installations vs 2028 target to Key numbers·3 lines already there, not repeated·Show·Undo"
    );
    expect(line(1)).toBe(
      "Added 2025 installations vs 2028 target to Key numbers·1 line already there, not repeated·Show·Undo"
    );
  });
});

describe("FilingView — a filing stored before 13 Oct that made parts from a list", () => {
  it("still restores after a reload and reads as an ordinary filed line, with Show and Undo", () => {
    // As stored then: `fromList` (no longer in the schema) and an empty new part.
    const stored = {
      ...filing({
        entries: [
          { changeId: "p1", where: "1. Market size", sid: "s1", kind: "new_part", what: "" },
          {
            changeId: "p2",
            where: "2. Players",
            sid: "s2",
            kind: "new_part",
            what: "",
            empty: true,
          },
        ],
      }),
      fromList: { made: 2, existing: [] },
    };
    const restored = filingFromToolCalls([{ name: "moe_file", output: stored }]);
    expect(restored).not.toBeNull();
    expect(restored).not.toHaveProperty("fromList");

    const h = handlers();
    render(<FilingView state={restoredFilingState(restored!)} handlers={h} />);
    const line = screen.getByTestId("moe-filed-line").textContent;
    expect(line).toBe("Added 2 parts to the simpledoc: Market size, Players·Show·Undo");
    expect(line).not.toMatch(/from the list/);
    fireEvent.click(screen.getByTestId("moe-filed-show"));
    expect(h.onShow).toHaveBeenCalledWith(expect.objectContaining({ id: "f1" }), "s1");
    fireEvent.click(screen.getByTestId("moe-filed-undo"));
    expect(h.onUndo).toHaveBeenCalledWith("f-f1");
  });
});

describe("FilingView — one line per turn (point 65)", () => {
  const entry = (n: number, name: string) => ({
    changeId: `c${n}`,
    where: `${n}. ${name}`,
    sid: `s${n}`,
    kind: "new_part" as const,
    what: "",
    empty: true,
  });

  it("a 12-part contents filing is one short line with Show and Undo", () => {
    const names = [
      "Cover",
      "Market size",
      "Growth",
      ...Array.from({ length: 9 }, (_, i) => `P${i}`),
    ];
    const h = handlers();
    render(
      <FilingView
        state={filed(filing({ entries: names.map((n, i) => entry(i + 1, n)) }))}
        handlers={h}
      />
    );
    expect(screen.getByTestId("moe-filed-line").textContent).toBe(
      "Added 12 parts to the simpledoc: Cover, Market size, Growth and 9 more·Show·Undo"
    );
    fireEvent.click(screen.getByTestId("moe-filed-show"));
    expect(h.onShow).toHaveBeenCalledWith(expect.objectContaining({ id: "f1" }), "s1");
  });

  it("filings of one turn read as one line, and its Undo carries the one key", () => {
    const h = handlers();
    const state = filed(filing({ id: "f3", entries: [entry(3, "Growth")] }), {
      earlier: [
        filing({ id: "f1", entries: [entry(1, "Cover")] }),
        filing({ id: "f2", entries: [entry(2, "Market size")] }),
      ],
    });
    render(<FilingView state={state} handlers={h} />);
    expect(screen.getAllByTestId("moe-filed-line")).toHaveLength(1);
    expect(screen.getByTestId("moe-filed-line").textContent).toContain(
      "Added 3 parts to the simpledoc: Cover, Market size, Growth"
    );
    fireEvent.click(screen.getByTestId("moe-filed-undo"));
    expect(h.onUndo).toHaveBeenCalledWith("k1");
  });

  it("a later filing that added nothing does not flip the line to Not added", () => {
    const state = filed(
      filing({
        id: "f2",
        entries: [],
        notAdded: {
          text: "Not added: nothing new for the report",
          suggestedTitle: "x",
          answer: null,
        },
      }),
      { earlier: [filing({ id: "f1", entries: [entry(1, "Cover")] })] }
    );
    render(<FilingView state={state} handlers={handlers()} />);
    expect(screen.getByTestId("moe-filed-line").textContent).toContain("Added to");
    expect(screen.queryByTestId("moe-filing-notadded")).toBeNull();
  });

  it("an Undo that went through for part of the turn: names both, never claims a full undo, offers Try again", () => {
    const h = handlers();
    const state = filed(filing({ id: "f2", entries: [entry(2, "Market size")] }), {
      earlier: [filing({ id: "f1", entries: [entry(1, "Cover")], undone: true })],
      notice: "That part changed since; use the version list",
    });
    render(<FilingView state={state} handlers={h} />);
    expect(screen.getByTestId("moe-filed-partial").textContent).toBe(
      "Taken back: Cover. Could not take back: Market size."
    );
    expect(screen.queryByTestId("moe-filing-undone")).toBeNull();
    expect(screen.getByTestId("moe-filed-undo").textContent).toBe("Try again");
  });

  it("a turn partly taken back on purpose (no failed Undo) shows what is still in, with Undo, and what went", () => {
    // The walk's chat: one filing put four parts in, a second added to "3. What it costs" and was undone on its own
    // from a roll back's strip. Nothing failed, so no "Could not take back" and no "Try again".
    const parts = ["The shortlist", "Safety first — NICU level", "What it costs", "How to choose"];
    const state = filed(
      filing({
        id: "f2",
        entries: [{ ...entry(3, "What it costs"), kind: "added_to_part" as const, empty: false }],
        undone: true,
      }),
      { earlier: [filing({ id: "f1", entries: parts.map((p, i) => entry(i + 1, p)) })] }
    );
    const h = handlers();
    render(<FilingView state={state} handlers={h} />);
    const line = screen.getByTestId("moe-filed-line").textContent ?? "";
    expect(line).toContain(
      "Added 4 parts to the simpledoc: The shortlist, Safety first — NICU level, What it costs and 1 more"
    );
    expect(screen.queryByTestId("moe-filed-partial")).toBeNull();
    expect(line).not.toContain("Could not take back");
    expect(screen.getByTestId("moe-filed-taken-back").textContent).toBe(
      "Taken back: a change to What it costs."
    );
    expect(screen.getByTestId("moe-filed-undo").textContent).toBe("Undo");
    fireEvent.click(screen.getByTestId("moe-filed-undo"));
    expect(h.onUndo).toHaveBeenCalledWith("k1");
  });

  it("all of it taken back reads once as taken back", () => {
    const state = filed(filing({ id: "f2", entries: [entry(2, "Market size")], undone: true }), {
      earlier: [filing({ id: "f1", entries: [entry(1, "Cover")], undone: true })],
    });
    render(<FilingView state={state} handlers={handlers()} />);
    expect(screen.getByTestId("moe-filing-undone").textContent).toBe(
      "Taken back out of the simpledoc."
    );
  });

  it("while the turn's answer is still coming the filed line waits", () => {
    const { rerender } = render(
      <FilingView state={filed(filing())} handlers={handlers()} holding />
    );
    expect(screen.queryByTestId("moe-filed-line")).toBeNull();
    rerender(<FilingView state={filed(filing())} handlers={handlers()} />);
    expect(screen.getByTestId("moe-filed-line")).toBeTruthy();
  });
});
