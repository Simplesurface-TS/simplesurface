// @vitest-environment jsdom

/**
 * Release #73 — a file in the chat (contract §2): the Offer (the file, two questions with answers
 * picked, no price, Make … · Not now; blocked offers with their buttons), the running line with Stop, the Card, and the
 * stopped/failed line. The API is mocked at `apiFetch`, so these run the real store and the real client calls.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { FileJob, FileOffer } from "@simplesurface/shared";
import type * as ApiLib from "@/lib/api";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof ApiLib;
  return {
    ...actual,
    apiFetch: (path: string, opts?: RequestInit) => fetchMock(path, opts),
    apiDownloadDocumentAsFile: vi.fn(async () => new ArrayBuffer(4)),
    getActiveClerkToken: vi.fn(async () => "test-token"),
  };
});

import { FileJobView, FileOfferView } from "../file-offer";
import { StorylinePane } from "../storyline-pane";
import { useStorylineStore } from "@/lib/storyline-store";
import {
  cardSavesPending,
  clearFilePolls,
  flushCardSaves,
  POLL_MS,
  useFileJobsStore,
} from "@/lib/file-jobs-store";
import { useDocumentStore } from "@/lib/document-store";
import { useReadLooksStore } from "@/lib/read-looks-store";

const REPORT = "11111111-1111-4111-8111-111111111111";
const PPTX = "55555555-5555-4555-8555-555555555555";

function offer(over: Partial<FileOffer> = {}): FileOffer {
  return {
    offerId: "of1",
    threadId: "r1",
    format: "pptx",
    documentId: REPORT,
    documentTitle: "Private-label coffee pods, Germany",
    units: "about 12 slides",
    balanceUsd: 4.82,
    questions: [
      {
        id: "reader",
        label: "Who will read them?",
        options: ["Board members", "Investment committee", "Merchandising team"],
        picked: "Board members",
      },
      {
        id: "look",
        label: "Which look?",
        options: ["Ledger", "Monsoon", "Graphite"],
        picked: "Ledger",
      },
    ],
    partsWithMaterial: 5,
    partsTotal: 6,
    alternatives: ["docx", "xlsx"],
    blocked: null,
    status: "open",
    jobId: null,
    ...over,
  };
}

/** The running line as the server words it (F1 timer: lib/file-job-timing.ts, copy:jobs.RUNNING_LINE's defaults). */
const runningLine = (stage: string, leftSeconds: number | null = 120): FileJob["running"] => ({
  stage,
  leftSeconds,
  at: new Date().toISOString(),
  words: {
    under: "under a minute left",
    one: "about a minute left",
    many: "about {{n}} min left",
    hours: "more than an hour left",
    over: "Taking longer than usual · {{stage}}",
    over_plain: "Taking longer than usual",
  },
});

function job(over: Partial<FileJob> = {}): FileJob {
  const steps = over.steps ?? [
    "Reading the report",
    "Planning the slides",
    "Drawing charts",
    "Checking figures",
  ];
  return {
    id: "job1",
    threadId: "r1",
    format: "pptx",
    status: "running",
    steps,
    stepIndex: 1,
    quoteUsd: 0.2,
    chargedUsd: 0,
    documentId: null,
    fileName: null,
    units: null,
    flags: [],
    snapshotAt: "2026-10-08T10:42:00.000Z",
    reportChangedSince: false,
    endedNote: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    // A running job is read with its running line (the server's), on the step it is at.
    ...((over.status ?? "running") === "running"
      ? { running: runningLine(steps[over.stepIndex ?? 1] ?? "") }
      : {}),
    ...over,
  };
}

const done = (over: Partial<FileJob> = {}) =>
  job({
    status: "done",
    stepIndex: 3,
    chargedUsd: 0.19,
    documentId: PPTX,
    fileName: "Private-label coffee pods, Germany.pptx",
    units: "12 slides",
    ...over,
  });

/** Routes the mocked apiFetch by method + path. */
function routes(table: Record<string, (body: unknown) => unknown>) {
  fetchMock.mockImplementation(async (path: string, opts?: RequestInit) => {
    const key = `${opts?.method ?? "GET"} ${path}`;
    const handler = table[key];
    if (!handler) throw new Error(`unexpected ${key}`);
    return handler(opts?.body ? JSON.parse(String(opts.body)) : undefined);
  });
}

/**
 * The server's side of a new deck's card (S6, lib/file-jobs.ts saveCard): GET reads it; PUT saves the analyst's card on
 * the version it was made on (another is refused 409 card_changed), keeping Moe's rows and taking their order and titles.
 */
function cardServer(first: FileOffer) {
  let card: FileOffer = { cardVersion: 0, ...first };
  const puts: {
    cardVersion: number;
    outline: { id: string; title: string }[];
    title?: string;
    thesis?: string;
  }[] = [];
  const byId = new Map((first.outline ?? []).map((r) => [r.id, r]));
  return {
    puts,
    now: () => card,
    /** Someone else changes the card (another tab, a collaborator): the next save from this screen is refused. */
    changeElsewhere: (keep: string[]) => {
      card = {
        ...card,
        cardVersion: (card.cardVersion ?? 0) + 1,
        outline: keep.map((id) => byId.get(id)!),
      };
    },
    routes: {
      "GET /moe/files/offers/of1": () => card,
      "PUT /moe/files/offers/of1/card": (body: unknown) => {
        const b = body as (typeof puts)[number];
        puts.push(b);
        if (b.cardVersion !== (card.cardVersion ?? 0))
          throw {
            status: 409,
            body: {
              error: "card_changed",
              message: "This card was changed somewhere else, so it now shows the latest version.",
            },
          };
        card = {
          ...card,
          cardVersion: b.cardVersion + 1,
          outline: b.outline.flatMap((k) => {
            const r = byId.get(k.id);
            return r ? [{ ...r, title: k.title.replace(/\s+/g, " ").trim() || r.title }] : [];
          }),
          ...(b.title?.trim() ? { title: b.title.trim() } : {}),
          ...(b.thesis?.trim() ? { thesis: b.thesis.trim() } : {}),
        };
        return card;
      },
    } as Record<string, (body: unknown) => unknown>,
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  clearFilePolls();
  useFileJobsStore.setState({ offers: {}, jobs: {} });
  useDocumentStore.setState({ workspaceId: null, docsById: {}, docOrder: [] });
  useStorylineStore.setState({ open: null });
});
afterEach(() => {
  cleanup();
  clearFilePolls();
  vi.useRealTimers();
  // The looks read from a template in a test stay out of the next (the list is the session's).
  useReadLooksStore.setState({ byWorkspace: {} });
});

describe("FileOfferView — the offer", () => {
  it("shows the file and two questions with answers already picked, and no price", async () => {
    routes({ "GET /moe/files/offers/of1": () => offer() });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-title")).textContent).toBe(
      "Slides of the simpledoc (Private-label coffee pods, Germany)"
    );
    // The price is for after the run: the done line reports the spend.
    expect(screen.queryByTestId("moe-file-offer-price")).toBeNull();
    expect(screen.getByTestId("moe-file-offer").textContent).not.toMatch(/¢|\$\d|balance/i);
    expect(screen.getByText("Who will read them?")).toBeTruthy();
    expect(screen.getByTestId("moe-file-offer-q-reader-0").getAttribute("aria-pressed")).toBe(
      "true"
    );
    expect(screen.getByTestId("moe-file-offer-q-look-0").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("moe-file-offer-make").textContent).toBe("Make slides");
    expect(screen.getByTestId("moe-file-offer-not-now").textContent).toBe("Not now");
  });

  it("a question with one option is a plain line, not a choice, and Start still sends it", async () => {
    const started: unknown[] = [];
    routes({
      // The label as every deck offer stores it, before this card and after: the line is written from the id.
      "GET /moe/files/offers/of1": () =>
        offer({
          questions: [
            { id: "reader", label: "Who reads it", options: ["partners"], picked: "partners" },
          ],
        }),
      "POST /moe/files/jobs": (body) => {
        started.push(body);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const line = await screen.findByTestId("moe-file-offer-q-reader");
    expect(line.textContent).toBe("For partners");
    expect(line.tagName).toBe("P");
    expect(screen.queryByTestId("moe-file-offer-q-reader-0")).toBeNull();
    expect(screen.queryByRole("group", { name: "Who reads it" })).toBeNull();
    expect(screen.queryByText(/Who reads it/)).toBeNull();
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    await screen.findByTestId("moe-file-job-running");
    expect(started).toEqual([
      { offerId: "of1", answers: { reader: "partners" }, onlyPartsWithMaterial: true },
    ]);
  });

  it("an older offer stored with another reader label still reads as the plain line", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        offer({
          questions: [{ id: "reader", label: "For", options: ["The board"], picked: "The board" }],
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-q-reader")).textContent).toBe(
      "For The board"
    );
  });

  it("answers are links (the picked one has a ✓)", async () => {
    routes({ "GET /moe/files/offers/of1": () => offer() });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const ledger = await screen.findByTestId("moe-file-offer-q-look-0");
    expect(ledger.textContent).toBe("✓Ledger");
    expect(ledger.className).not.toContain("rounded-full");
  });

  it("Make starts the job with the answers picked, and the running line takes the offer's place", async () => {
    const started: unknown[] = [];
    routes({
      "GET /moe/files/offers/of1": () => offer(),
      "POST /moe/files/jobs": (body) => {
        started.push(body);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-offer-q-reader-1"));
    expect(screen.getByTestId("moe-file-offer-to-come").textContent).toBe(
      "1 of 6 parts still says “To come”; the slides leave it out."
    );
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    const running = await screen.findByTestId("moe-file-job-running");
    expect(started).toEqual([
      {
        offerId: "of1",
        answers: { reader: "Investment committee", look: "Ledger" },
        // The fixture has parts still to come: slides are made from the parts with material, and the offer says so.
        onlyPartsWithMaterial: true,
      },
    ]);
    // F1 timer: the stage first, then the time left.
    expect(running.textContent).toMatch(/^Planning the slides · .*left·Stop$/);
    expect(screen.queryByTestId("moe-file-offer")).toBeNull();
  });

  describe("a deck's title field", () => {
    const titled = () =>
      offer({
        documentId: null,
        documentTitle: "The inference market",
        title: "The inference market",
        partsWithMaterial: 0,
        partsTotal: 0,
      });

    it("shows the title, editable, and Start sends the title as the analyst left it", async () => {
      const started: Record<string, unknown>[] = [];
      routes({
        "GET /moe/files/offers/of1": () => titled(),
        "POST /moe/files/jobs": (body) => {
          started.push(body as Record<string, unknown>);
          return job();
        },
        "GET /moe/files/jobs/job1": () => job(),
      });
      render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
      // The field is the name: the heading does not repeat it in brackets.
      expect((await screen.findByTestId("moe-file-offer-title")).textContent).toBe(
        "Slides from the chat"
      );
      const input = screen.getByTestId("moe-file-offer-title-input") as HTMLInputElement;
      expect(input.value).toBe("The inference market");
      fireEvent.change(input, { target: { value: "Test Title 2027 – Inference" } });
      fireEvent.click(screen.getByTestId("moe-file-offer-make"));
      await screen.findByTestId("moe-file-job-running");
      expect(started[0]).toMatchObject({ offerId: "of1", title: "Test Title 2027 – Inference" });
    });

    it("unedited, Start sends the offer's own title; an offer with no title field sends none", async () => {
      const started: Record<string, unknown>[] = [];
      routes({
        "GET /moe/files/offers/of1": () => titled(),
        "GET /moe/files/offers/of2": () => offer({ offerId: "of2", format: "docx", questions: [] }),
        "POST /moe/files/jobs": (body) => {
          started.push(body as Record<string, unknown>);
          return job();
        },
        "GET /moe/files/jobs/job1": () => job(),
      });
      render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
      fireEvent.click(await screen.findByTestId("moe-file-offer-make"));
      await screen.findByTestId("moe-file-job-running");
      expect(started[0]!.title).toBe("The inference market");
      cleanup();
      render(<FileOfferView offerId="of2" onOpen={vi.fn()} />);
      expect(screen.queryByTestId("moe-file-offer-title-input")).toBeNull();
      fireEvent.click(await screen.findByTestId("moe-file-offer-make"));
      await waitFor(() => expect(started).toHaveLength(2));
      expect(started[1]).not.toHaveProperty("title");
    });
  });

  describe("sign-off for a deck of 40 or more slides", () => {
    const SIGN_OFF_LINE =
      "Up to $1.50 for 45 slides. You're charged what it costs, never more than this.";
    const bigOffer = () =>
      offer({
        questions: [
          { id: "slides", label: "How many slides", options: ["45", "41", "50"], picked: "45" },
        ],
        signOff: { capUsd: 1.5, estimateUsd: 0.76, slides: 45 },
      });

    it("shows one plain line above Make, and Make sends acceptCapUsd", async () => {
      const started: unknown[] = [];
      routes({
        "GET /moe/files/offers/of1": () => bigOffer(),
        "POST /moe/files/jobs": (body) => {
          started.push(body);
          return job();
        },
        "GET /moe/files/jobs/job1": () => job(),
      });
      render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
      const line = await screen.findByTestId("moe-file-offer-sign-off");
      expect(line.textContent).toBe(SIGN_OFF_LINE);
      // Above the button, not under it.
      const make = screen.getByTestId("moe-file-offer-make");
      expect(line.compareDocumentPosition(make) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(make);
      await screen.findByTestId("moe-file-job-running");
      expect(started).toEqual([
        {
          offerId: "of1",
          answers: { slides: "45" },
          onlyPartsWithMaterial: true,
          acceptCapUsd: 1.5,
        },
      ]);
    });

    it("changing the count to under 40 hides the line, and the start carries no cap", async () => {
      const big = bigOffer();
      big.questions[0]!.options = ["45", "12", "50"];
      const started: Record<string, unknown>[] = [];
      routes({
        "GET /moe/files/offers/of1": () => big,
        "POST /moe/files/jobs": (body) => {
          started.push(body as Record<string, unknown>);
          return job();
        },
        "GET /moe/files/jobs/job1": () => job(),
      });
      render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
      await screen.findByTestId("moe-file-offer-sign-off");
      fireEvent.click(screen.getByTestId("moe-file-offer-q-slides-1"));
      expect(screen.queryByTestId("moe-file-offer-sign-off")).toBeNull();
      expect(screen.getByTestId("moe-file-offer").textContent).not.toMatch(/¢|\$\d/);
      // Back to the count the cap is for: the line is back.
      fireEvent.click(screen.getByTestId("moe-file-offer-q-slides-0"));
      expect(screen.getByTestId("moe-file-offer-sign-off").textContent).toBe(SIGN_OFF_LINE);
      fireEvent.click(screen.getByTestId("moe-file-offer-q-slides-1"));
      fireEvent.click(screen.getByTestId("moe-file-offer-make"));
      await screen.findByTestId("moe-file-job-running");
      expect(started).toHaveLength(1);
      expect(started[0]).toEqual({
        offerId: "of1",
        answers: { slides: "12" },
        onlyPartsWithMaterial: true,
      });
      expect(started[0]).not.toHaveProperty("acceptCapUsd");
    });

    it("an offer under 40 slides shows no line and no price field is read", async () => {
      routes({ "GET /moe/files/offers/of1": () => offer() });
      render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
      await screen.findByTestId("moe-file-offer-title");
      expect(screen.queryByTestId("moe-file-offer-sign-off")).toBeNull();
    });

    it("picking a count the offer carries no cap for: the server asks, the line appears, the next Make accepts it", async () => {
      const started: Record<string, unknown>[] = [];
      routes({
        "GET /moe/files/offers/of1": () => bigOffer(),
        "POST /moe/files/jobs": (body) => {
          started.push(body as Record<string, unknown>);
          if (!(body as { acceptCapUsd?: number }).acceptCapUsd)
            throw Object.assign(new Error("sign_off_required"), {
              status: 422,
              body: {
                error: "sign_off_required",
                message: "A deck this size needs your OK on its spend limit first.",
                signOff: { capUsd: 1.5, estimateUsd: 0.7, slides: 41 },
              },
            });
          return job();
        },
        "GET /moe/files/jobs/job1": () => job(),
      });
      render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
      await screen.findByTestId("moe-file-offer-sign-off");
      fireEvent.click(screen.getByTestId("moe-file-offer-q-slides-1")); // 41
      expect(screen.queryByTestId("moe-file-offer-sign-off")).toBeNull();
      fireEvent.click(screen.getByTestId("moe-file-offer-make"));
      expect((await screen.findByTestId("moe-file-offer-sign-off")).textContent).toBe(
        "Up to $1.50 for 41 slides. You're charged what it costs, never more than this."
      );
      expect(screen.getByTestId("moe-file-offer-start-error").textContent).toMatch(/needs your OK/);
      expect(started).toHaveLength(1);
      expect(started[0]).not.toHaveProperty("acceptCapUsd");
      fireEvent.click(screen.getByTestId("moe-file-offer-make"));
      await screen.findByTestId("moe-file-job-running");
      expect(started[1]).toEqual({
        offerId: "of1",
        answers: { slides: "41" },
        onlyPartsWithMaterial: true,
        acceptCapUsd: 1.5,
      });
    });
  });

  it("a refusal (402) is said in plain words under the offer, and nothing starts", async () => {
    routes({
      "GET /moe/files/offers/of1": () => offer(),
      "POST /moe/files/jobs": () => {
        // As apiFetch throws it: the stable key as the message, the server's words in the body.
        throw Object.assign(new Error("balance_low"), {
          status: 402,
          body: {
            error: "balance_low",
            message: "Your balance is 6¢. These slides cost about 20¢.",
          },
        });
      },
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-offer-make"));
    expect((await screen.findByTestId("moe-file-offer-start-error")).textContent).toBe(
      "Your balance is 6¢. These slides cost about 20¢."
    );
    expect(screen.getByTestId("moe-file-offer-make")).toBeTruthy();
  });

  it("Not now takes the offer away and says nothing", async () => {
    routes({ "GET /moe/files/offers/of1": () => offer() });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-offer-not-now"));
    expect(screen.queryByTestId("moe-file-offer")).toBeNull();
    expect(screen.queryByTestId("moe-file-offer-dismissed")).toBeNull();
  });

  it("a superseded offer shows nothing; one being made, or answered, stays", async () => {
    routes({ "GET /moe/files/offers/of1": () => offer() });
    const { rerender } = render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-offer");
    rerender(<FileOfferView offerId="of1" onOpen={vi.fn()} superseded />);
    expect(screen.queryByTestId("moe-file-offer")).toBeNull();
    expect(screen.queryByText("Make slides")).toBeNull();
    // An offer already answered ("Not now") shows nothing either.
    act(() => useFileJobsStore.getState().dismiss("of1"));
    expect(screen.queryByTestId("moe-file-offer")).toBeNull();
  });

  it("C4b: a card a newer one replaced shows as a superseded card does, even where it is the newest offer shown", async () => {
    routes({ "GET /moe/files/offers/of1": () => offer({ status: "replaced" }) });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    await waitFor(() => expect(useFileJobsStore.getState().offers.of1?.offer).toBeTruthy());
    expect(screen.queryByTestId("moe-file-offer")).toBeNull();
    expect(screen.queryByText("Make slides")).toBeNull();
    // It is an older card, not a declined one: the store keeps it as loaded, not dismissed.
    expect(useFileJobsStore.getState().offers.of1?.dismissed).toBeFalsy();
  });

  it("walk 26 Nov: a deck card kept apart stays under its answer when a newer answer holds another deck's card", async () => {
    routes({ "GET /moe/files/offers/of1": () => offer({ apart: true }) });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} superseded />);
    expect(await screen.findByTestId("moe-file-offer")).toBeTruthy();
    cleanup();
    // Replaced by a card of its own deck, it is an older card, as before.
    useFileJobsStore.setState({ offers: {} });
    routes({ "GET /moe/files/offers/of1": () => offer({ apart: true, status: "replaced" }) });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} superseded />);
    await waitFor(() => expect(useFileJobsStore.getState().offers.of1?.offer).toBeTruthy());
    expect(screen.queryByTestId("moe-file-offer")).toBeNull();
  });

  it("an emptied report takes away an offer made from it, not one made from the chat alone", async () => {
    routes({
      "GET /moe/files/offers/of1": () => offer(),
      "GET /moe/files/offers/of2": () =>
        offer({ offerId: "of2", documentId: null, documentTitle: "Market answer" }),
    });
    const { rerender } = render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-offer");
    rerender(<FileOfferView offerId="of1" onOpen={vi.fn()} reportEmptied />);
    expect(screen.queryByTestId("moe-file-offer")).toBeNull();
    cleanup();
    render(<FileOfferView offerId="of2" onOpen={vi.fn()} reportEmptied />);
    expect(await screen.findByTestId("moe-file-offer")).toBeTruthy();
  });

  it("slides with no report are slides from the chat", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        offer({ documentId: null, documentTitle: "Market answer" }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-title")).textContent).toBe(
      "Slides from the chat (Market answer)"
    );
    expect(screen.getByTestId("moe-file-offer").textContent).not.toMatch(/¢/);
  });

  it("an Excel offer is a workbook from the chat", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        offer({
          format: "xlsx",
          documentId: null,
          documentTitle: "GSK P&L for FY26",
          units: "a workbook",
          questions: [],
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-title")).textContent).toBe(
      "XLSX workbook from the chat (GSK P&L for FY26)"
    );
    expect(screen.getByTestId("moe-file-offer").textContent).not.toMatch(/¢|workbook\./);
  });

  it("a Word file offer reads the file and the action", async () => {
    routes({
      "GET /moe/files/offers/of1": () => offer({ format: "docx", units: "9 pages", questions: [] }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-title")).textContent).toBe(
      "DOCX file of the simpledoc (Private-label coffee pods, Germany)"
    );
    expect(screen.queryByTestId("moe-file-offer-price")).toBeNull();
    expect(screen.getByTestId("moe-file-offer-make").textContent).toBe("Make the DOCX file");
  });

  it("blocked by balance: the plain reason, then Add funds · Not now", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    routes({
      "GET /moe/files/offers/of1": () =>
        offer({
          balanceUsd: 0.06,
          blocked: {
            reason: "balance_low",
            text: "Your balance is 6¢, so I can't start these yet. Your answers are kept.",
          },
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const view = await screen.findByTestId("moe-file-offer");
    expect(view.textContent).toContain(
      "Your balance is 6¢, so I can't start these yet. Your answers are kept."
    );
    expect(screen.getByTestId("moe-file-offer-add-funds").textContent).toBe("Add funds");
    expect(screen.getByTestId("moe-file-offer-not-now")).toBeTruthy();
    expect(screen.queryByTestId("moe-file-offer-make")).toBeNull();
    fireEvent.click(screen.getByTestId("moe-file-offer-add-funds"));
    expect(open).toHaveBeenCalledWith("/settings/billing", "_blank", "noopener");
    expect(screen.getByTestId("moe-file-offer-funds-opened")).toBeTruthy();
  });

  it("a thin report: the offer says so in one plain line and still has Make and Not now", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        offer({
          units: "5 slides",
          note: "The material is thin: the report has 129 words, enough for about 5 slides, so this offer is for 5, not the 8 asked.",
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-note")).textContent).toMatch(
      /The material is thin: the report has 129 words/
    );
    expect(screen.getByTestId("moe-file-offer-make")).toBeTruthy();
    expect(screen.getByTestId("moe-file-offer-not-now")).toBeTruthy();
  });

  it("a full report has no thin line", async () => {
    routes({ "GET /moe/files/offers/of1": () => offer() });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-offer-make");
    expect(screen.queryByTestId("moe-file-offer-note")).toBeNull();
  });

  it("blocked as too short: Make slides from 3 parts · Keep working", async () => {
    const started: unknown[] = [];
    routes({
      "GET /moe/files/offers/of1": () =>
        offer({
          partsWithMaterial: 3,
          partsTotal: 5,
          blocked: { reason: "too_short", text: "Parts 4 and 5 are empty." },
        }),
      "POST /moe/files/jobs": (body) => {
        started.push(body);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-from-parts")).textContent).toBe(
      "Make slides from 3 parts"
    );
    expect(screen.getByTestId("moe-file-offer-keep-working").textContent).toBe("Keep working");
    fireEvent.click(screen.getByTestId("moe-file-offer-from-parts"));
    await screen.findByTestId("moe-file-job-running");
    expect(started[0]).toMatchObject({ onlyPartsWithMaterial: true });
  });
});

/**
 * The exact set of lines a card shows, one entry per piece of text the analyst sees (CEO, 22 Oct: the card is facts and
 * actions). A new line on the card fails these tests until the test is changed with it.
 */
function shownLines(card: HTMLElement): string[] {
  const out: string[] = [];
  const walk = (el: Element) => {
    const kids = Array.from(el.children);
    if (kids.length === 0 || el.getAttribute("data-testid")?.startsWith("moe-file-card-")) {
      const t = (el.textContent ?? "").trim();
      if (t) out.push(t);
      return;
    }
    kids.forEach(walk);
  };
  walk(card);
  return out;
}

describe("FileJobView — a deck written while it polishes (deck latency PR 2)", () => {
  const DECK = "6f1d3b1e-0a53-4c2a-9d50-3a0f6f0c9a11";
  it("running and openable: a quiet Polishing line, Open live, Stop still there", async () => {
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({ deck: "simpleslides", openable: { documentId: DECK } } as Partial<FileJob>),
    });
    const onOpen = vi.fn();
    render(<FileJobView jobId="job1" onOpen={onOpen} />);
    expect((await screen.findByTestId("moe-file-job-polishing")).textContent).toBe(
      "Written. Polishing the slides"
    );
    expect(screen.getByTestId("moe-file-job-stop")).toBeTruthy();
    fireEvent.click(screen.getByTestId("moe-file-job-open"));
    expect(onOpen).toHaveBeenCalledWith(DECK);
  });

  it("running and not openable (the setting off): today's running line, no Open", async () => {
    routes({ "GET /moe/files/jobs/job1": () => job({ deck: "simpleslides" } as Partial<FileJob>) });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-job-running");
    expect(screen.queryByTestId("moe-file-job-polishing")).toBeNull();
    expect(screen.queryByTestId("moe-file-job-open")).toBeNull();
  });
});

describe("FileJobView — running, Stop, stopped and failed", () => {
  it("Stop stops it; a stop that charged nothing says not charged (a .pptx deck, as on staging)", async () => {
    const stopped = job({ status: "stopped", endedNote: "Stopped while drawing charts." });
    routes({
      "GET /moe/files/jobs/job1": () => job(),
      "POST /moe/files/jobs/job1/stop": () => stopped,
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-job-stop"));
    const ended = await screen.findByTestId("moe-file-job-ended");
    expect(screen.getByTestId("moe-file-job-ended-line").textContent).toBe(
      "The slides stopped before they finished · not charged"
    );
    expect(ended.textContent).not.toMatch(/nothing was charged/i);
    expect(fetchMock).toHaveBeenCalledWith("/moe/files/jobs/job1/stop", { method: "POST" });
    fireEvent.click(screen.getByTestId("moe-file-job-why"));
    expect(screen.getByTestId("moe-file-job-why-text").textContent).toBe(
      "Stopped while drawing charts."
    );
  });

  it("a simpleslides deck: a stop that charged nothing says who stopped it and that nothing was charged, no price", async () => {
    const DECK = { deck: "simpleslides" as const };
    const stopped = job({ status: "stopped", endedNote: "Stopped while drawing charts.", ...DECK });
    routes({
      "GET /moe/files/jobs/job1": () => job(DECK),
      "POST /moe/files/jobs/job1/stop": () => stopped,
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-job-stop"));
    const ended = await screen.findByTestId("moe-file-job-ended");
    // deck-progress (8 Dec): the brief's words; before, "The slides stopped before they finished · not charged".
    expect(screen.getByTestId("moe-file-job-ended-line").textContent).toBe(
      "You stopped it. Nothing was charged."
    );
    expect(ended.textContent).not.toMatch(/¢|\$/);
    expect(fetchMock).toHaveBeenCalledWith("/moe/files/jobs/job1/stop", { method: "POST" });
    fireEvent.click(screen.getByTestId("moe-file-job-why"));
    expect(screen.getByTestId("moe-file-job-why-text").textContent).toBe(
      "You stopped it while drawing charts."
    );
  });

  it("a failed file that charged nothing says not charged", async () => {
    routes({ "GET /moe/files/jobs/job1": () => job({ status: "failed", chargedUsd: 0 }) });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-job-ended-line")).textContent).toMatch(
      / · not charged$/
    );
  });

  it("a charge that didn't save is never called not charged", async () => {
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({ status: "failed", chargedUsd: 0, settlementFailed: true }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-job-ended-line")).textContent).not.toMatch(
      /not charged/
    );
  });

  it("a stopped file that ran says what it charged (the one billing rule)", async () => {
    const stopped = (over: Partial<FileJob> = {}) =>
      job({
        status: "stopped",
        chargedUsd: 0.05,
        endedNote: "Stopped while drawing charts.",
        ...over,
      });
    routes({
      "GET /moe/files/jobs/job1": () => job(),
      "POST /moe/files/jobs/job1/stop": () => stopped(),
    });
    const { unmount } = render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-job-stop"));
    await screen.findByTestId("moe-file-job-ended");
    expect(screen.getByTestId("moe-file-job-ended-line").textContent).toBe(
      "The slides stopped before they finished · 5¢"
    );
    unmount();
    // A simpleslides deck says who stopped it.
    routes({ "GET /moe/files/jobs/job2": () => stopped({ id: "job2", deck: "simpleslides" }) });
    render(<FileJobView jobId="job2" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-job-ended-line")).textContent).toBe(
      "You stopped it. 5¢ was charged."
    );
  });

  it("review-1415 B2: a stopped DOCX and a stopped XLSX read exactly as on staging", async () => {
    const DOCX_STEPS = ["Reading the simpledoc", "Writing the DOCX file", "Checking the file"];
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({
          format: "docx",
          steps: DOCX_STEPS,
          status: "stopped",
          chargedUsd: 0,
          costUsd: 0.12,
          charged: false,
          endedNote: "Stopped while writing the DOCX file.",
        }),
      "GET /moe/files/jobs/job2": () =>
        job({
          id: "job2",
          format: "xlsx",
          steps: ["Reading the chat", "Building the workbook"],
          status: "stopped",
          chargedUsd: 0.05,
          endedNote: "Stopped while building the workbook.",
        }),
    });
    const { unmount } = render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-job-ended-line")).textContent).toBe(
      "The DOCX file stopped before it finished · 12¢ · not charged"
    );
    fireEvent.click(screen.getByTestId("moe-file-job-why"));
    expect(screen.getByTestId("moe-file-job-why-text").textContent).toBe(
      "Stopped while writing the DOCX file."
    );
    unmount();
    render(<FileJobView jobId="job2" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-job-ended-line")).textContent).toBe(
      "The spreadsheet stopped before it finished · 5¢"
    );
    fireEvent.click(screen.getByTestId("moe-file-job-why"));
    expect(screen.getByTestId("moe-file-job-why-text").textContent).toBe(
      "Stopped while building the workbook."
    );
  });

  it("CTO (8 Dec): a deck being saved shows no Stop; any other file still has Stop then", async () => {
    const saving = { deck: "simpleslides" as const, saving: true as const };
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({
          ...saving,
          stepIndex: 3,
          running: runningLine("Saving", 0),
        }),
      "GET /moe/files/jobs/job2": () => job({ id: "job2", format: "docx" }),
    });
    const { unmount } = render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-job-line")).textContent).toBe("Saving");
    expect(screen.queryByTestId("moe-file-job-stop")).toBeNull();
    unmount();
    render(<FileJobView jobId="job2" onOpen={vi.fn()} />);
    expect(await screen.findByTestId("moe-file-job-stop")).toBeTruthy();
  });

  it("a stopped deck on an unmetered account puts no price on work nobody paid for", async () => {
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({
          deck: "simpleslides",
          status: "stopped",
          chargedUsd: 0,
          costUsd: 0.38,
          charged: false,
          endedNote: "Stopped while drawing charts.",
        }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-job-ended");
    // 8 Dec: "The slides stopped before they finished · $1.53 · not charged".
    expect(screen.getByTestId("moe-file-job-ended-line").textContent).toBe(
      "You stopped it. Nothing was charged."
    );
    fireEvent.click(screen.getByTestId("moe-file-job-why"));
    expect(screen.getByTestId("moe-file-job-why-text").textContent).toBe(
      "You stopped it while drawing charts."
    );
  });

  it("a failed file offers Try again (a new offer, shown again first) and Why", async () => {
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({ status: "failed", chargedUsd: 0.02, endedNote: "The writer timed out." }),
      "POST /moe/files/offer": (body) => {
        // A deck's Try again copies the outline the analyst agreed (the server reads it from this job).
        expect(body).toEqual({ threadId: "r1", format: "pptx", againOf: "job1" });
        return offer({ offerId: "of2" });
      },
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const ended = await screen.findByTestId("moe-file-job-ended");
    expect(ended.textContent).toBe("The slides didn't finish · 2¢Try again·Why");
    fireEvent.click(screen.getByTestId("moe-file-job-retry"));
    expect(await screen.findByTestId("moe-file-offer")).toBeTruthy();
  });

  it("a failed workbook's Try again names the job too, so the retry keeps its exact title and assumptions", async () => {
    let sent: unknown = null;
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({ format: "xlsx", status: "failed", chargedUsd: 0.02, endedNote: "Timed out." }),
      "POST /moe/files/offer": (body) => {
        sent = body;
        return offer({ offerId: "of2", format: "xlsx" });
      },
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-job-ended");
    fireEvent.click(screen.getByTestId("moe-file-job-retry"));
    await waitFor(() => expect(sent).toEqual({ threadId: "r1", format: "xlsx", againOf: "job1" }));
  });

  it("walk 10 Nov: Try again under a failed change to a deck runs the same change again, with no second press", async () => {
    const started: Record<string, unknown>[] = [];
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({
          status: "failed",
          chargedUsd: 0.05,
          endedNote:
            "Stopped while looking at the finished slides: it was costing more than its price.",
        }),
      "POST /moe/files/offer": () =>
        offer({
          offerId: "of2",
          documentId: null,
          questions: [],
          units: "1 slide added",
          edit: {
            fileId: PPTX,
            changes: [{ kind: "add", slide: 2, change: "Government schemes" }],
          },
        }),
      "POST /moe/files/jobs": (body) => {
        started.push(body as Record<string, unknown>);
        return job({ id: "job2", status: "running" });
      },
      "GET /moe/files/jobs/job2": () => job({ id: "job2", status: "running" }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-job-ended-line")).textContent).toBe(
      "The slides didn't finish · 5¢"
    );
    fireEvent.click(screen.getByTestId("moe-file-job-retry"));
    await waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]).toMatchObject({ offerId: "of2" });
  });

  it("tester 10 Nov, job 0de76a9a: a change that changed nothing is never a finished file; it says so, and why", async () => {
    const why =
      "Slide 1 is the cover, drawn from the title and the reader, so it was left as it is: ask for a new title to change it.";
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({
          status: "done",
          documentId: PPTX,
          fileName: "US midterms and Indian stocks.pptx",
          edited: { fileId: PPTX, line: why, earlier: null, unchanged: true },
        }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const ended = await screen.findByTestId("moe-file-job-ended");
    expect(screen.getByTestId("moe-file-job-ended-line").textContent).toBe(
      "Nothing changed in the slides · not charged"
    );
    expect(ended.textContent).toContain(why);
    expect(screen.queryByTestId("moe-file-card")).toBeNull();
    expect(screen.queryByTestId("moe-file-card-earlier")).toBeNull();
    expect(screen.queryByTestId("moe-file-job-retry")).toBeNull();
  });

  it("nothing changed because the change reached its cost limit: Try again is offered, and runs the change", async () => {
    const why =
      "The change reached its cost limit before this slide held, so slide 5 wasn't changed.";
    const started: Record<string, unknown>[] = [];
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({
          status: "done",
          chargedUsd: 0.04,
          documentId: PPTX,
          edited: { fileId: PPTX, line: why, earlier: null, unchanged: true, retry: true },
        }),
      "POST /moe/files/offer": () =>
        offer({
          offerId: "of2",
          documentId: null,
          questions: [],
          units: "slide 5 changed",
          edit: { fileId: PPTX, changes: [{ slide: 5, change: "Plainer" }] },
        }),
      "POST /moe/files/jobs": (body) => {
        started.push(body as Record<string, unknown>);
        return job({ id: "job2", status: "running" });
      },
      "GET /moe/files/jobs/job2": () => job({ id: "job2", status: "running" }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-job-ended")).textContent).toContain(why);
    fireEvent.click(screen.getByTestId("moe-file-job-retry"));
    await waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]).toMatchObject({ offerId: "of2" });
  });

  it("a failure the same material would repeat: no Try again, and the line says what would help (live, 3 Nov)", async () => {
    const help =
      "The spreadsheet couldn't be made. None of the inputs had figures I could use. Ask for the figures in the chat first, then make the spreadsheet again.";
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({ format: "xlsx", status: "failed", chargedUsd: 0.02, endedNote: help, repeats: true }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const ended = await screen.findByTestId("moe-file-job-ended");
    expect(ended.textContent).toBe(`The spreadsheet didn't finish · 2¢${help}`);
    expect(screen.queryByTestId("moe-file-job-retry")).toBeNull();
    expect(screen.queryByTestId("moe-file-job-why")).toBeNull();
  });

  it("running: one line, the stage first (a deck's with its count), then how long is left, and Stop", async () => {
    routes({
      "GET /moe/files/jobs/job1": () =>
        ({
          ...job({ stepIndex: 2, running: runningLine("Drawing charts · 2 of 5", 130) }),
          progress: { done: 2, total: 5 },
        }) as FileJob,
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-job-line")).textContent).toMatch(
      /^Drawing charts · 2 of 5 · about 2 min left$/
    );
    const running = screen.getByTestId("moe-file-job-running");
    expect(running.textContent).toMatch(/^Drawing charts · 2 of 5 · about 2 min left·Stop$/);
  });

  it("running past the usual time: it says so with the stage, never a time counting up", async () => {
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({ stepIndex: 3, running: runningLine("Checking figures", null) }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-job-line")).textContent).toBe(
      "Taking longer than usual · checking figures"
    );
  });

  it("XLSX, running: the line names the step it is on", async () => {
    routes({
      "GET /moe/files/jobs/job1": () =>
        job({
          format: "xlsx",
          stepIndex: 1,
          steps: ["Reading the material", "Writing the file", "Checking the figures"],
        }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-job-line")).textContent).toMatch(
      /^Writing the file · about 2 min left$/
    );
  });

  it("follows a running job until it is done, then shows the card", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let reads = 0;
    routes({
      "GET /moe/files/jobs/job1": () => {
        reads += 1;
        return reads < 3 ? job({ stepIndex: reads }) : done();
      },
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    expect(await screen.findByTestId("moe-file-job-running")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS + 100);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS + 100);
    });
    expect(await screen.findByTestId("moe-file-card")).toBeTruthy();
    const after = reads;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    // Done: no more reads.
    expect(reads).toBe(after);
  });
});

describe("FileJobView — the done card: the file's name, the charge and Download, nothing else", () => {
  const XLSX = "66666666-6666-4666-8666-666666666666";
  const DOCX = "77777777-7777-4777-8777-777777777777";
  // What the maker writes for the bench: none of it reaches the card.
  const BENCH_NOTES = {
    resultLine:
      "Your storyline, in 12 slides. Made. Every typed-in figure is in the material. 1 figure couldn't be traced to a source: Revenue FY25 (sheet P&L, C12).",
    flags: [
      "Not in the slides yet: 1. Introduction.",
      "Worth a look: slides 2, 5.",
      "Made on the everyday models: the $$ service didn't answer.",
      "Not found in the workspace, so not used: brief.pdf.",
    ],
  };

  it("PPTX: exactly the name, the charge and Download; the name opens the file; Download offers PPTX and PDF", async () => {
    const onOpen = vi.fn();
    routes({
      "GET /moe/files/jobs/job1": () => done({ ...BENCH_NOTES, counts: { asked: 12, made: 12 } }),
    });
    render(<FileJobView jobId="job1" title="Private-label coffee pods, Germany" onOpen={onOpen} />);
    const card = await screen.findByTestId("moe-file-card");
    expect(shownLines(card)).toEqual(["Private-label coffee pods, Germany", "19¢", "Download"]);
    fireEvent.click(screen.getByTestId("moe-file-card-title"));
    expect(onOpen).toHaveBeenCalledWith(PPTX);
    fireEvent.click(screen.getByTestId("moe-file-card-download"));
    expect(screen.getByTestId("moe-file-card-formats").textContent).toBe("PPTXPDF");
    expect(shownLines(card)).toEqual([
      "Private-label coffee pods, Germany",
      "19¢",
      "Download",
      "PPTXPDF",
    ]);
  });

  it("PPTX short of the ask: the count beside the name, '12 agreed · 5 made'", async () => {
    routes({
      "GET /moe/files/jobs/job1": () => done({ ...BENCH_NOTES, counts: { asked: 12, made: 5 } }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const card = await screen.findByTestId("moe-file-card");
    expect(shownLines(card)).toEqual([
      "Private-label coffee pods, Germany",
      "12 agreed · 5 made · 19¢",
      "Download",
    ]);
  });

  it("a workbook that left something out says so under its name, with the count and the names", async () => {
    const line =
      "Left out, 2 items nothing in the material gives: Price per unit, base; Revenue forecasts, 2025–2029.";
    routes({
      "GET /moe/files/jobs/job1": () =>
        done({ format: "xlsx", fileName: "Heat pump model.xlsx", leftOutLine: line }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const card = await screen.findByTestId("moe-file-card");
    expect(shownLines(card)).toEqual(["Heat pump model", "19¢", "Download", line]);
  });

  it("a deck that changed a title the analyst wrote says so under its name (live walk C5)", async () => {
    const line = "Your slide 4 title said 23%; its sources say 22%, so I used 22%.";
    routes({
      "GET /moe/files/jobs/job1": () => done({ titlesLine: line }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const card = await screen.findByTestId("moe-file-card");
    expect(shownLines(card)).toContain(line);
    expect(screen.getByTestId("moe-file-card-titles").textContent).toBe(line);
  });

  it("a simplesheet says whose its inputs are, by count, under its name (walk 18 Nov r3)", async () => {
    const made = "Made. Of its 6 inputs, 1 is from your sources and 5 are Moe's assumptions.";
    routes({
      "GET /moe/files/jobs/job1": () =>
        done({ format: "xlsx", fileName: "Heat pump model.xlsx", madeLine: made }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const card = await screen.findByTestId("moe-file-card");
    expect(shownLines(card)).toEqual(["Heat pump model", "19¢", "Download", made]);
    expect(screen.getByTestId("moe-file-card-made").textContent).toBe(made);
  });

  it('a deck made on an unmetered account says what it cost: "38¢ · not charged"', async () => {
    routes({
      "GET /moe/files/jobs/job1": () =>
        done({ fileName: "Market.pptx", chargedUsd: 0, costUsd: 0.38, charged: false }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const card = await screen.findByTestId("moe-file-card");
    expect(shownLines(card)).toEqual(["Market", "38¢ · not charged", "Download"]);
  });

  it("uses the file's name when the offer title is a correction message", async () => {
    routes({
      "GET /moe/files/jobs/job1": () => done({ fileName: "Market.pptx" }),
    });
    render(<FileJobView jobId="job1" title="Please fix the second slide" onOpen={vi.fn()} />);
    const card = await screen.findByTestId("moe-file-card");
    expect(screen.getByTestId("moe-file-card-title").textContent).toBe("Market");
    expect(card.textContent).not.toContain("Please fix the second slide");
  });

  it("shows the file's name and the charge on the done card", async () => {
    routes({
      "GET /moe/files/jobs/job1": () => done({ fileName: "Market.pptx", chargedUsd: 0.19 }),
    });
    render(<FileJobView jobId="job1" title="Please fix the second slide" onOpen={vi.fn()} />);
    const card = await screen.findByTestId("moe-file-card");
    expect(shownLines(card)).toEqual(["Market", "19¢", "Download"]);
    expect(card.textContent).not.toContain("Please fix the second slide");
  });

  it("a file older than the simpledoc says so on its title line, before the charge", async () => {
    routes({
      "GET /moe/files/jobs/job1": () =>
        done({ ...BENCH_NOTES, counts: { asked: 12, made: 5 }, reportChangedSince: true }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const card = await screen.findByTestId("moe-file-card");
    expect(shownLines(card)).toEqual([
      "Private-label coffee pods, Germany",
      "12 agreed · 5 made · older than the simpledoc · 19¢",
      "Download",
    ]);
  });

  it("DOCX: exactly the name, the charge and Download; Download offers DOCX and PDF", async () => {
    routes({
      "GET /moe/files/jobs/job1": () =>
        done({
          ...BENCH_NOTES,
          format: "docx",
          documentId: DOCX,
          chargedUsd: 0.06,
          units: "9 pages",
          fileName: "Private-label coffee pods, Germany.docx",
        }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const card = await screen.findByTestId("moe-file-card");
    expect(shownLines(card)).toEqual(["Private-label coffee pods, Germany", "6¢", "Download"]);
    fireEvent.click(screen.getByTestId("moe-file-card-download"));
    expect(screen.getByTestId("moe-file-card-formats").textContent).toBe("DOCXPDF");
  });

  it("XLSX: exactly the name, the charge and Download; one format, so Download saves it at once", async () => {
    const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() });
    useDocumentStore.setState({ workspaceId: "ws1" } as never);
    routes({
      "GET /moe/files/jobs/job1": () =>
        done({
          ...BENCH_NOTES,
          format: "xlsx",
          documentId: XLSX,
          chargedUsd: 0.31,
          fileName: "Coffee market.xlsx",
          units: "14 figures, 3 tables",
        }),
      // A finished file joins the open workspace's file list, which reads the document.
      [`GET /documents/${XLSX}`]: () => ({
        id: XLSX,
        workspaceId: "ws1",
        title: "Coffee market.xlsx",
        format: "xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sizeBytes: 1,
        version: 1,
        position: 0,
        createdAt: "2026-10-08T10:42:00.000Z",
        updatedAt: "2026-10-08T10:42:00.000Z",
      }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const card = await screen.findByTestId("moe-file-card");
    expect(shownLines(card)).toEqual(["Coffee market", "31¢", "Download"]);
    fireEvent.click(screen.getByTestId("moe-file-card-download"));
    expect(screen.queryByTestId("moe-file-card-formats")).toBeNull();
    await waitFor(() => expect(save).toHaveBeenCalled());
    save.mockRestore();
  });

  it("nothing charged (a settlement that failed): no money at all, never 'Nothing charged'", async () => {
    routes({ "GET /moe/files/jobs/job1": () => done({ quoteUsd: 0.4, chargedUsd: 0 }) });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const card = await screen.findByTestId("moe-file-card");
    expect(shownLines(card)).toEqual(["Private-label coffee pods, Germany", "Download"]);
  });
});

describe("FileJobView — slides: the preview", () => {
  const page = (n: number) => ({
    page: n,
    layout: {
      elements: [
        {
          kind: "text",
          box: { x: 48, y: 40, w: 600, h: 30 },
          runs: [{ text: `Slide ${n} point`, bold: true }],
          lines: [{ runs: [{ text: `Slide ${n} point`, bold: true }], w: 120 }],
          size: 22,
          lineHeight: 26.4,
          color: "#14264A",
          align: "left",
          valign: "top",
        },
      ],
      overflow: [],
      notes: [],
      keys: [],
      calcs: [],
    },
  });

  it("while the file is built, the preview of the same slides shows, with no line about it", async () => {
    routes({
      "GET /moe/files/jobs/job1": () => job({ stepIndex: 4, preview: true }),
      "GET /moe/files/jobs/job1/preview": () => [page(1), page(2)],
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    expect(await screen.findAllByTestId("moe-slides-preview-page")).toHaveLength(2);
    expect(screen.getByText("Slide 2 point")).toBeTruthy();
    expect(screen.getByTestId("moe-file-job-running").textContent).not.toMatch(/Preview ready/);
  });

  it("a preview that can't be shown says so; the PPTX file is still there", async () => {
    routes({
      "GET /moe/files/jobs/job1": () => done({ preview: true }),
      "GET /moe/files/jobs/job1/preview": () => {
        throw new Error("404");
      },
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-slides-preview-failed")).textContent).toBe(
      "The preview couldn't be shown here; the PPTX file is ready."
    );
    expect(screen.getByTestId("moe-file-card-download")).toBeTruthy();
  });
});

describe("FileJobView — the PDF in the Download menu", () => {
  it("shows that it is working, then the PDF is saved from a real link", async () => {
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    Object.assign(URL, {
      createObjectURL: vi.fn(() => "blob:pdf-1"),
      revokeObjectURL: vi.fn(),
    });
    let release: (r: Response) => void = () => undefined;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() => new Promise<Response>((resolve) => (release = resolve)));
    routes({ "GET /moe/files/jobs/job1": () => done() });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-card-download"));
    fireEvent.click(screen.getByTestId("moe-file-card-format-pdf"));
    // A slow rendition: the item says it is making the PDF and cannot be pressed twice.
    const making = await screen.findByText("Making the PDF…");
    expect((making as HTMLButtonElement).disabled).toBe(true);
    release(new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 }));
    // It tried to save, and the PDF item is now the link that saves it by a real press.
    await waitFor(() => expect(screen.getByTestId("moe-file-card-format-pdf").tagName).toBe("A"));
    expect(click).toHaveBeenCalled();
    const link = screen.getByTestId("moe-file-card-format-pdf") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("blob:pdf-1");
    expect(link.getAttribute("download")).toBe("Private-label coffee pods, Germany.pdf");
    expect(screen.queryByText(/The PDF is ready/)).toBeNull();
    fetchSpy.mockRestore();
    click.mockRestore();
  });

  it("a rendition that fails says one plain line and the item is back", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("boom", { status: 502 }));
    routes({ "GET /moe/files/jobs/job1": () => done() });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-card-download"));
    fireEvent.click(screen.getByTestId("moe-file-card-format-pdf"));
    expect((await screen.findByTestId("moe-file-card-note")).textContent).toBe(
      "Couldn't make the PDF. Try again, or download the file."
    );
    expect(screen.getByTestId("moe-file-card-format-pdf").textContent).toBe("PDF");
    fetchSpy.mockRestore();
  });
});

describe("FileJobView — a simpleslides deck's downloads go through the deck's exporter", () => {
  const DECK = "66666666-6666-4666-8666-666666666666";
  const PPTX_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  // The card after "change slide 2" on live (26 Nov): a change to a deck, no file extension on its name.
  const changed = (over: Partial<FileJob> = {}) =>
    done({
      deck: "simpleslides",
      documentId: DECK,
      fileName: "German coffee pods",
      units: "4 slides",
      edited: {
        fileId: DECK,
        line: "Slide 2 changed; the other 3 are as they were.",
        earlier: 3,
      },
      ...over,
    });
  /** The browser's fetch: each URL asked, answered as the deck's exporter answers. */
  function exporter() {
    const asked: string[] = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      asked.push(url);
      if (/\/simpleslides\/pptx(\?|$)/.test(url))
        return new Response(new Uint8Array([80, 75, 3, 4]), {
          status: 200,
          headers: { "content-type": PPTX_TYPE },
        });
      if (/\/simpleslides\/pdf(\?|$)/.test(url))
        return new Response(new Uint8Array([37, 80, 68, 70]), {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      return new Response('{"kind":"simpleslides","v":2}', { status: 200 });
    });
    return { asked, restore: () => spy.mockRestore() };
  }
  let click: ReturnType<typeof vi.spyOn>;
  let saved: { href: string; download: string }[];
  beforeEach(async () => {
    saved = [];
    click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      saved.push({ href: this.href, download: this.download });
    });
    let n = 0;
    Object.assign(URL, {
      createObjectURL: vi.fn(() => `blob:made-${++n}`),
      revokeObjectURL: vi.fn(),
    });
    const api = await import("@/lib/api");
    vi.mocked(api.apiDownloadDocumentAsFile).mockClear();
  });
  afterEach(() => click.mockRestore());

  const raw = async (asked: string[]) => {
    const api = await import("@/lib/api");
    // Never the stored file (the deck's JSON), its Document Server rendition, or a version's stored bytes.
    expect(api.apiDownloadDocumentAsFile).not.toHaveBeenCalled();
    expect(asked.some((u) => /\/rendition|\/versions\/\d+\/content/.test(u))).toBe(false);
  };

  it("a changed deck's PPTX is made by the deck's exporter and saved as a .pptx", async () => {
    const ex = exporter();
    routes({ "GET /moe/files/jobs/job1": () => changed() });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-card-download"));
    const pptx = screen.getByTestId("moe-file-card-format-file");
    expect(pptx.textContent).toBe("PPTX");
    fireEvent.click(pptx);
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(ex.asked).toEqual([
      expect.stringMatching(new RegExp(`/documents/${DECK}/simpleslides/pptx$`)),
    ]);
    expect(saved).toEqual([{ href: "blob:made-1", download: "German coffee pods.pptx" }]);
    // The item is a button again, never a link to the file just made.
    expect(screen.getByTestId("moe-file-card-format-file").tagName).toBe("BUTTON");
    await raw(ex.asked);
    ex.restore();
  });

  it("27 Nov walk: a deck's PPTX and PDF are made again on every press, so a look changed in between is in the file", async () => {
    const ex = exporter();
    routes({ "GET /moe/files/jobs/job1": () => changed() });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-card-download"));
    fireEvent.click(screen.getByTestId("moe-file-card-format-file"));
    await waitFor(() => expect(saved).toHaveLength(1));
    // The deck's look is changed here (or in the viewer, or by Moe): the next press asks the exporter again.
    await waitFor(() =>
      expect(screen.getByTestId("moe-file-card-format-file").textContent).toBe("PPTX")
    );
    fireEvent.click(screen.getByTestId("moe-file-card-format-file"));
    await waitFor(() => expect(saved).toHaveLength(2));
    fireEvent.click(screen.getByTestId("moe-file-card-format-pdf"));
    await waitFor(() => expect(saved).toHaveLength(3));
    fireEvent.click(screen.getByTestId("moe-file-card-format-pdf"));
    await waitFor(() => expect(saved).toHaveLength(4));
    expect(ex.asked.map((u) => u.replace(/^.*\/simpleslides\//, ""))).toEqual([
      "pptx",
      "pptx",
      "pdf",
      "pdf",
    ]);
    expect(saved.map((s) => s.href)).toEqual([
      "blob:made-1",
      "blob:made-2",
      "blob:made-3",
      "blob:made-4",
    ]);
    await raw(ex.asked);
    ex.restore();
  });

  it("a changed deck's PDF is made by the deck's exporter, never the Document Server rendition", async () => {
    const ex = exporter();
    routes({ "GET /moe/files/jobs/job1": () => changed() });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-card-download"));
    fireEvent.click(screen.getByTestId("moe-file-card-format-pdf"));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(screen.getByTestId("moe-file-card-format-pdf").tagName).toBe("BUTTON");
    expect(ex.asked).toEqual([
      expect.stringMatching(new RegExp(`/documents/${DECK}/simpleslides/pdf$`)),
    ]);
    expect(saved).toEqual([{ href: "blob:made-1", download: "German coffee pods.pdf" }]);
    expect(screen.queryByTestId("moe-file-card-note")).toBeNull();
    await raw(ex.asked);
    ex.restore();
  });

  it("a new deck's card offers the same PPTX and PDF", async () => {
    const ex = exporter();
    routes({ "GET /moe/files/jobs/job1": () => changed({ edited: undefined }) });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-card-download"));
    fireEvent.click(screen.getByTestId("moe-file-card-format-file"));
    await waitFor(() => expect(ex.asked).toHaveLength(1));
    expect(ex.asked[0]).toMatch(/\/simpleslides\/pptx$/);
    await raw(ex.asked);
    ex.restore();
  });

  it("Earlier version is that version's PPTX from the deck's exporter, never its raw JSON", async () => {
    const ex = exporter();
    routes({ "GET /moe/files/jobs/job1": () => changed() });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-card-earlier"));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(ex.asked).toEqual([
      expect.stringMatching(new RegExp(`/documents/${DECK}/simpleslides/pptx\\?version=3$`)),
    ]);
    expect(saved[0]!.download).toBe("German coffee pods (earlier version).pptx");
    await raw(ex.asked);
    ex.restore();
  });

  it("an export that can't be made says the exporter's line, and nothing is saved", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ message: "The PDF couldn't be made just now." }), {
        status: 503,
      })
    );
    routes({ "GET /moe/files/jobs/job1": () => changed() });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-card-download"));
    fireEvent.click(screen.getByTestId("moe-file-card-format-pdf"));
    expect((await screen.findByTestId("moe-file-card-note")).textContent).toBe(
      "The PDF couldn't be made just now."
    );
    expect(saved).toEqual([]);
    spy.mockRestore();
  });
});

describe("FileOfferView — a deck's outline (decks S2)", () => {
  const rows = (n: number, flagged: number[] = []) =>
    Array.from({ length: n }, (_, i) => ({
      id: `r${i + 1}`,
      title: `Point ${i + 2} as a sentence`,
      from: { answers: [1] },
      fromLabel: "From: the answer “The market”",
      ...(flagged.includes(i)
        ? { flag: "Nothing to draw on yet: remove it, or ask Moe to write it." }
        : {}),
    }));
  const deck = (over: Partial<FileOffer> = {}) =>
    offer({
      documentId: null,
      documentTitle: "Coffee pods",
      title: "Coffee pods",
      units: "4 slides",
      questions: [],
      partsWithMaterial: 0,
      partsTotal: 0,
      outline: rows(3),
      ...over,
    });

  it("lists the slides numbered as the deck numbers them, each with what it draws on; no count to pick", async () => {
    routes({ "GET /moe/files/offers/of1": () => deck() });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const list = await screen.findAllByTestId("moe-file-offer-outline-row");
    expect(list).toHaveLength(3);
    expect(screen.getByTestId("moe-file-offer-outline").textContent).toContain(
      "Slides · 4 with the cover"
    );
    expect(list[0]!.textContent).toContain("2");
    // Titles wrap in full as text; Edit opens the whole title in place.
    expect(screen.getAllByTestId("moe-file-offer-outline-text")[0]!.textContent).toBe(
      "Point 2 as a sentence"
    );
    expect(screen.getAllByTestId("moe-file-offer-outline-from")[0]!.textContent).toBe(
      "From: the answer “The market”"
    );
    expect(screen.queryByTestId("moe-file-offer-q-slides-0")).toBeNull();
    expect((screen.getByTestId("moe-file-offer-make") as HTMLButtonElement).disabled).toBe(false);
  });

  it("walk 10 Nov (offer d33ee65d): a flagged row has one way on besides Remove: Ask Moe to write it, sent once", async () => {
    const sent: string[] = [];
    routes({ "GET /moe/files/offers/of1": () => deck({ outline: rows(3, [1]) }) });
    render(
      <FileOfferView
        offerId="of1"
        onOpen={vi.fn()}
        onSend={(t) => {
          sent.push(t);
          return true;
        }}
      />
    );
    const flag = await screen.findByTestId("moe-file-offer-outline-flag");
    expect(flag.textContent).toBe(
      "Nothing to draw on yet: remove it, or ask Moe to write it. Ask Moe to write it"
    );
    const ask = screen.getByTestId("moe-file-offer-outline-ask") as HTMLButtonElement;
    fireEvent.click(ask);
    expect(sent).toEqual([
      'Slide 3 ("Point 3 as a sentence") has nothing to draw on yet: write what it needs, and bring the card back with it.',
    ]);
    expect(ask.disabled).toBe(true);
    // Make slides still waits for the row: the new card Moe offers is the way on.
    expect((screen.getByTestId("moe-file-offer-make") as HTMLButtonElement).disabled).toBe(true);
    // Only the flagged row has it.
    expect(screen.getAllByTestId("moe-file-offer-outline-ask")).toHaveLength(1);
  });

  it("a flagged row holds Make slides until it is removed; Start sends the rows kept and their titles", async () => {
    const started: unknown[] = [];
    const server = cardServer(deck({ outline: rows(3, [1]) }));
    routes({
      ...server.routes,
      "POST /moe/files/jobs": (body) => {
        started.push(body);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-outline-flag")).textContent).toBe(
      "Nothing to draw on yet: remove it, or ask Moe to write it."
    );
    // Said once, on its row, with a short pointer by the link instead of a line under the rows.
    expect(screen.getByTestId("moe-file-offer-outline-held").textContent).toBe("waits for slide 3");
    const make = screen.getByTestId("moe-file-offer-make") as HTMLButtonElement;
    expect(make.disabled).toBe(true);
    // Not now stays available.
    expect((screen.getByTestId("moe-file-offer-not-now") as HTMLButtonElement).disabled).toBe(
      false
    );
    fireEvent.click(screen.getAllByTestId("moe-file-offer-outline-remove")[1]!);
    expect(screen.getAllByTestId("moe-file-offer-outline-row")).toHaveLength(2);
    expect(screen.queryByTestId("moe-file-offer-outline-flag")).toBeNull();
    expect(screen.queryByTestId("moe-file-offer-outline-held")).toBeNull();
    expect(make.disabled).toBe(false);
    fireEvent.click(screen.getAllByTestId("moe-file-offer-outline-edit")[0]!);
    fireEvent.change(screen.getByTestId("moe-file-offer-outline-title"), {
      target: { value: "  The market grew   fast " },
    });
    fireEvent.click(make);
    await screen.findByTestId("moe-file-job-running");
    expect(started).toEqual([
      {
        offerId: "of1",
        answers: {},
        onlyPartsWithMaterial: false,
        title: "Coffee pods",
        // The card's edits were saved before Start (S6): it names the version they made.
        cardVersion: 1,
        outline: [
          { id: "r1", title: "The market grew fast" },
          { id: "r3", title: "Point 4 as a sentence" },
        ],
      },
    ]);
    expect(server.puts).toHaveLength(1);
  });

  it("a 40-slide outline shows the sign-off; removing a row takes it under the line, and Start carries no cap", async () => {
    const started: Record<string, unknown>[] = [];
    const server = cardServer(
      deck({
        units: "40 slides",
        outline: rows(39),
        signOff: { capUsd: 1.5, estimateUsd: 0.82, slides: 40 },
      })
    );
    routes({
      ...server.routes,
      "POST /moe/files/jobs": (body) => {
        started.push(body as Record<string, unknown>);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(
      <>
        <FileOfferView offerId="of1" onOpen={vi.fn()} />
        <StorylinePane />
      </>
    );
    expect((await screen.findByTestId("moe-file-offer-sign-off")).textContent).toBe(
      "Up to $1.50 for 40 slides, the cover included, plus a Sources page. You're charged what it costs, never more than this."
    );
    // 3.5.16: a 40-slide card shows its outline section by section; its rows are edited in the storyline beside it.
    fireEvent.click(screen.getByTestId("moe-file-offer-storyline-open"));
    fireEvent.click(
      within(screen.getByTestId("storyline-pane")).getAllByTestId(
        "moe-file-offer-outline-remove"
      )[0]!
    );
    expect(screen.queryByTestId("moe-file-offer-sign-off")).toBeNull();
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    await screen.findByTestId("moe-file-job-running");
    expect(started[0]).not.toHaveProperty("acceptCapUsd");
    expect(started[0]!.outline).toHaveLength(38);
  });

  // 3.5.16: a long HTML deck in five sections: 33 rows, the cover, five openers and a summary are the 40.
  const sectioned = (n: number) =>
    rows(n).map((r, i) => ({ ...r, section: `Section ${Math.min(5, Math.floor(i / 7) + 1)}` }));

  it("3.5.16: a 40-slide deck in sections: the card says the split and shows the outline section by section", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        deck({
          units: "40 slides",
          outline: sectioned(33),
          deckMax: 40,
          signOff: { capUsd: 9.5, estimateUsd: 6.1, slides: 40, required: true },
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-outline-count")).textContent).toBe(
      "Slides · 40 with the cover, 5 section openers and a summary"
    );
    expect(screen.getByTestId("moe-file-offer-outline").dataset.card).toBe("summary");
    const sections = within(screen.getByTestId("moe-file-offer-outline-sections"));
    expect(
      sections.getAllByTestId("moe-file-offer-outline-section").map((s) => s.textContent)
    ).toEqual([
      "Section 1 · slides 3–9 · section opener 2",
      "Section 2 · slides 11–17 · section opener 10",
      "Section 3 · slides 19–25 · section opener 18",
      "Section 4 · slides 27–33 · section opener 26",
      "Section 5 · slides 35–39 · section opener 34",
    ]);
    expect(sections.getByText("Summary · slide 40")).toBeTruthy();
    // No row is drawn in the chat: the whole outline opens beside it.
    expect(screen.queryByTestId("moe-file-offer-outline-row")).toBeNull();
    expect(screen.getByTestId("moe-file-offer-storyline-open").textContent).toBe(
      "Open the storyline"
    );
  });

  it("3.5.16: before a 40-slide deck starts the analyst signs off its cap; Make waits for it and sends it", async () => {
    const started: Record<string, unknown>[] = [];
    routes({
      "GET /moe/files/offers/of1": () =>
        deck({
          units: "40 slides",
          outline: sectioned(33),
          deckMax: 40,
          signOff: { capUsd: 9.5, estimateUsd: 6.1, slides: 40, required: true },
        }),
      "POST /moe/files/jobs": (body) => {
        started.push(body as Record<string, unknown>);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const box = (await screen.findByTestId("moe-file-offer-cap-sign-off-box")) as HTMLInputElement;
    expect(screen.getByTestId("moe-file-offer-cap-sign-off").textContent).toBe(
      "I sign off a spend cap of $9.50 for these 40 slides."
    );
    expect((screen.getByTestId("moe-file-offer-make") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(box);
    expect((screen.getByTestId("moe-file-offer-make") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    await screen.findByTestId("moe-file-job-running");
    expect(started[0]).toMatchObject({ acceptCapUsd: 9.5 });
    expect(started[0]!.outline).toHaveLength(33);
  });

  it("3.5.16: the storyline beside the chat: every row numbered as the deck will be, its openers and summary, edited as the card", async () => {
    const server = cardServer(
      deck({ units: "40 slides", outline: sectioned(33), deckMax: 40, viewerOwns: true })
    );
    routes(server.routes);
    render(
      <>
        <FileOfferView offerId="of1" onOpen={vi.fn()} />
        <StorylinePane />
      </>
    );
    fireEvent.click(await screen.findByTestId("moe-file-offer-storyline-open"));
    const pane = within(screen.getByTestId("storyline-pane"));
    expect(pane.getAllByTestId("moe-file-offer-outline-row")).toHaveLength(33);
    expect(pane.getAllByTestId("moe-file-offer-outline-opener").map((o) => o.textContent)).toEqual([
      "2 · Section opener",
      "10 · Section opener",
      "18 · Section opener",
      "26 · Section opener",
      "34 · Section opener",
    ]);
    expect(pane.getByTestId("moe-file-offer-outline-summary").textContent).toBe("40 · Summary");
    // Removing a row in the pane is the card's own edit: the count and the card say 39, saved on the card.
    fireEvent.click(pane.getAllByTestId("moe-file-offer-outline-remove")[0]!);
    expect(pane.getByTestId("moe-file-offer-outline-count").textContent).toBe(
      "Slides · 39 with the cover, 5 section openers and a summary"
    );
    await act(async () => {
      await flushCardSaves();
    });
    expect(server.puts.at(-1)!.outline).toHaveLength(32);
    fireEvent.click(pane.getByRole("button", { name: "Close the storyline" }));
    expect(screen.queryByTestId("storyline-pane")).toBeNull();
  });

  it("3.5.16: Moe changes the storyline: his newer card in the chat takes the pane; the older one never takes it back", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        deck({ units: "20 slides", outline: sectioned(19), deckMax: 40 }),
      "GET /moe/files/offers/of2": () =>
        deck({ offerId: "of2", units: "21 slides", outline: sectioned(20), deckMax: 40 }),
    });
    const { rerender } = render(
      <>
        <FileOfferView offerId="of1" onOpen={vi.fn()} />
        <StorylinePane />
      </>
    );
    fireEvent.click(await screen.findByTestId("moe-file-offer-storyline-open"));
    expect(useStorylineStore.getState().open?.offerId).toBe("of1");
    // Moe's next turn offers the card again with a slide added: the older card is now superseded.
    rerender(
      <>
        <FileOfferView offerId="of1" onOpen={vi.fn()} superseded />
        <FileOfferView offerId="of2" onOpen={vi.fn()} />
        <StorylinePane />
      </>
    );
    await waitFor(() => expect(useStorylineStore.getState().open?.offerId).toBe("of2"));
    expect(
      within(screen.getByTestId("storyline-pane")).getAllByTestId("moe-file-offer-outline-row")
    ).toHaveLength(20);
  });

  it("3.5.16: a colleague sees the storyline and cannot change it", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        deck({ units: "20 slides", outline: sectioned(19), deckMax: 40, viewerOwns: false }),
    });
    render(
      <>
        <FileOfferView offerId="of1" onOpen={vi.fn()} />
        <StorylinePane />
      </>
    );
    fireEvent.click(await screen.findByTestId("moe-file-offer-storyline-open"));
    const pane = within(screen.getByTestId("storyline-pane"));
    expect(pane.getByTestId("storyline-pane-line").textContent).toBe(
      "You can see this storyline; only the analyst who asked for the deck and Moe change it."
    );
    for (const b of pane.getAllByTestId("moe-file-offer-outline-remove"))
      expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(pane.queryByTestId("moe-file-offer-outline-grip")).toBeNull();
  });

  it("3.5.16: up to 12 slides every row stays on the card (no storyline), and a deck made the older way counts rows and the cover", async () => {
    routes({
      "GET /moe/files/offers/of1": () => deck({ units: "12 slides", outline: sectioned(11) }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-outline-count")).textContent).toBe(
      "Slides · 12 with the cover"
    );
    expect(screen.getAllByTestId("moe-file-offer-outline-row")).toHaveLength(11);
    expect(screen.queryByTestId("moe-file-offer-storyline-open")).toBeNull();
  });

  it("the 40-slide outline as shown: Make sends the cap with the rows", async () => {
    const started: Record<string, unknown>[] = [];
    routes({
      "GET /moe/files/offers/of1": () =>
        deck({
          units: "40 slides",
          outline: rows(39),
          signOff: { capUsd: 1.5, estimateUsd: 0.82, slides: 40 },
        }),
      "POST /moe/files/jobs": (body) => {
        started.push(body as Record<string, unknown>);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-offer-sign-off");
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    await screen.findByTestId("moe-file-job-running");
    expect(started[0]).toMatchObject({ acceptCapUsd: 1.5 });
    expect(started[0]!.outline).toHaveLength(39);
  });
});

describe("FileOfferView — the outline card as a plan to sign off (Phase 1 S6, CEO mock-up 6 Nov)", () => {
  type Row = NonNullable<FileOffer["outline"]>[number];
  const row = (i: number, over: Partial<Row> = {}): Row => ({
    id: `r${i}`,
    title: `Point ${i + 1} as a full sentence that wraps rather than being cut off`,
    from: { answers: [1] },
    fromLabel: "From: answer 1, part “Network growth”",
    ...over,
  });
  const deck = (over: Partial<FileOffer> = {}) =>
    offer({
      documentId: null,
      documentTitle: "India's public EV charging network",
      title: "India's public EV charging network",
      units: "4 slides",
      questions: [],
      partsWithMaterial: 0,
      partsTotal: 0,
      outline: [row(1), row(2), row(3)],
      ...over,
    });
  const first = () =>
    deck({
      firstOutline: true,
      thesis: "India's public charging network is growing fast, but it is too thin.",
      outline: [1, 2, 3].map((i) => row(i, { from: {}, fromLabel: "Nothing named yet" })),
    });

  it("A · a new outline reads as a plan: the one sentence, titles alone, one next-step line and the sign-off", async () => {
    const sent: string[] = [];
    routes({ "GET /moe/files/offers/of1": () => first() });
    render(
      <FileOfferView
        offerId="of1"
        onOpen={vi.fn()}
        onSend={(t) => {
          sent.push(t);
          return true;
        }}
      />
    );
    expect((await screen.findByTestId("moe-file-offer-thesis-text")).textContent).toBe(
      "India's public charging network is growing fast, but it is too thin."
    );
    expect(screen.getByTestId("moe-file-offer-thesis").textContent).toContain(
      "The one sentence · the cover's subtitle"
    );
    expect(screen.getAllByTestId("moe-file-offer-outline-row")).toHaveLength(3);
    // Empty is correct before research: no row is flagged, nothing is greyed, no "Nothing named yet".
    expect(screen.queryByTestId("moe-file-offer-outline-flag")).toBeNull();
    expect(screen.queryByTestId("moe-file-offer-outline-from")).toBeNull();
    expect(screen.queryByTestId("moe-file-offer-outline-material")).toBeNull();
    expect(screen.getByTestId("moe-file-offer-outline-next").textContent).toBe(
      "Next, Moe researches each slide and brings this card back with its figures and Make slides."
    );
    expect(screen.queryByTestId("moe-file-offer-make")).toBeNull();
    const signOff = screen.getByTestId("moe-file-offer-research") as HTMLButtonElement;
    expect(signOff.textContent).toBe("Looks right, research it");
    expect(signOff.disabled).toBe(false);
    fireEvent.click(signOff);
    // Pressing it is the analyst's go: an unchanged card sends the sign-off alone.
    expect(sent).toEqual(["Looks right, research it."]);
    expect(signOff.disabled).toBe(true);
  });

  it("A · the sign-off is the go alone: what the analyst changed is already saved on the card", async () => {
    const sent: string[] = [];
    const server = cardServer(first());
    routes(server.routes);
    render(
      <FileOfferView
        offerId="of1"
        onOpen={vi.fn()}
        onSend={(t) => {
          sent.push(t);
          return true;
        }}
      />
    );
    fireEvent.click(await screen.findByTestId("moe-file-offer-thesis-edit"));
    fireEvent.change(screen.getByTestId("moe-file-offer-thesis-input"), {
      target: { value: "The network is too thin outside the metros." },
    });
    fireEvent.click(screen.getByTestId("moe-file-offer-thesis-input-done"));
    fireEvent.click(screen.getAllByTestId("moe-file-offer-outline-remove")[1]!);
    fireEvent.click(screen.getAllByTestId("moe-file-offer-outline-edit")[0]!);
    fireEvent.change(screen.getByTestId("moe-file-offer-outline-title"), {
      target: { value: "Chargers multiplied since 2022" },
    });
    fireEvent.click(screen.getByTestId("moe-file-offer-outline-title-done"));
    // The handle moves a row with the arrow keys as well as by drag.
    fireEvent.keyDown(screen.getAllByTestId("moe-file-offer-outline-grip")[1]!, { key: "ArrowUp" });
    expect(screen.getAllByTestId("moe-file-offer-outline-row").map((r) => r.dataset.row)).toEqual([
      "r3",
      "r1",
    ]);
    // The message waits for the card's saves (moe-prompt sendMessage → flushCardSaves): here, the flush itself.
    await act(() => flushCardSaves());
    fireEvent.click(screen.getByTestId("moe-file-offer-research"));
    expect(sent).toEqual(["Looks right, research it."]);
    // The card Moe reads holds every change: the one sentence, the removal, the retitle and the new order.
    expect(server.now().thesis).toBe("The network is too thin outside the metros.");
    expect(server.now().outline!.map((r) => [r.id, r.title])).toEqual([
      ["r3", "Point 4 as a full sentence that wraps rather than being cut off"],
      ["r1", "Chargers multiplied since 2022"],
    ]);
  });

  it("G2 · the deck type line: Moe's pick shows; Change lists each type with when to use it; a pick is saved and goes with Make", async () => {
    const types = {
      deckType: "board-paper",
      deckTypes: [
        {
          id: "board-paper",
          name: "Board paper",
          when: "A board must approve, hold or gate a proposal.",
        },
        { id: "general", name: "General", when: "Anything the other deck types do not fit." },
      ],
      deckTypeWords: { label: "Deck type", change: "Change", close: "Done" },
    };
    const server = cardServer(deck(types));
    const puts: unknown[] = [];
    routes({
      ...server.routes,
      "PUT /moe/files/offers/of1/card": (body: unknown) => {
        puts.push(body);
        return server.routes["PUT /moe/files/offers/of1/card"]!(body);
      },
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const line = await screen.findByTestId("moe-file-offer-deck-type");
    expect(line.textContent).toBe("Deck type: Board paper·Change");
    fireEvent.click(screen.getByTestId("moe-file-offer-deck-type-change"));
    const list = screen.getByTestId("moe-file-offer-deck-type-list");
    expect(list.textContent).toContain("A board must approve, hold or gate a proposal.");
    expect(list.textContent).toContain("Anything the other deck types do not fit.");
    expect(screen.queryByTestId("moe-file-offer-deck-type-keeps")).toBeNull();
    fireEvent.click(screen.getByTestId("moe-file-offer-deck-type-general"));
    expect(screen.getByTestId("moe-file-offer-deck-type-name").textContent).toBe("General");
    expect(screen.queryByTestId("moe-file-offer-deck-type-list")).toBeNull();
    await act(() => flushCardSaves());
    expect(puts.at(-1)).toMatchObject({ deckType: "general" });
  });

  it("live 23 Nov · a type changed on the card says what it changes: the rows stay, each slide is made for the type", async () => {
    const types = {
      deckType: "board-paper",
      deckTypes: [
        { id: "board-paper", name: "Board paper", when: "A board must approve." },
        { id: "general", name: "General", when: "Anything else." },
      ],
      deckTypeWords: {
        label: "Deck type",
        change: "Change",
        close: "Done",
        keeps:
          "The slides listed stay as they are; {{name}} changes how each one is planned and written. Ask Moe to re-plan the outline for it.",
      },
    };
    routes(cardServer(deck(types)).routes);
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-offer-deck-type");
    // Picking the type it already has says nothing.
    fireEvent.click(screen.getByTestId("moe-file-offer-deck-type-change"));
    fireEvent.click(screen.getByTestId("moe-file-offer-deck-type-board-paper"));
    expect(screen.queryByTestId("moe-file-offer-deck-type-keeps")).toBeNull();
    fireEvent.click(screen.getByTestId("moe-file-offer-deck-type-change"));
    fireEvent.click(screen.getByTestId("moe-file-offer-deck-type-general"));
    expect(screen.getByTestId("moe-file-offer-deck-type-keeps").textContent).toBe(
      "The slides listed stay as they are; General changes how each one is planned and written. Ask Moe to re-plan the outline for it."
    );
  });

  it("live 23 Nov · a deck under 40 slides shows its cap over Make, the cover and the Sources page said", async () => {
    routes(
      cardServer(
        deck({
          units: "12 slides",
          outline: Array.from({ length: 11 }, (_, i) => row(i + 1)),
          signOff: { capUsd: 3, estimateUsd: 1.68, slides: 12 },
        })
      ).routes
    );
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-sign-off")).textContent).toBe(
      "Up to $3.00 for 12 slides, the cover included, plus a Sources page. You're charged what it costs, never more than this."
    );
  });

  it("the deck type stays the card's: a type Moe names later is a suggestion the analyst accepts", async () => {
    // 19 Nov: the card said General, and after research it said Board paper with no word.
    const types = {
      deckType: "general",
      deckTypeSuggested: "board-paper",
      deckTypes: [
        {
          id: "board-paper",
          name: "Board paper",
          when: "A board must approve, hold or gate a proposal.",
        },
        { id: "general", name: "General", when: "Anything the other deck types do not fit." },
      ],
      deckTypeWords: {
        label: "Deck type",
        change: "Change",
        close: "Done",
        suggests: "Moe suggests {{name}}",
        use: "Use it",
      },
    };
    const server = cardServer(deck(types));
    const puts: unknown[] = [];
    routes({
      ...server.routes,
      "PUT /moe/files/offers/of1/card": (body: unknown) => {
        puts.push(body);
        return server.routes["PUT /moe/files/offers/of1/card"]!(body);
      },
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    // The card's own type is what it shows; Moe's is a line under it, with a button.
    expect((await screen.findByTestId("moe-file-offer-deck-type-name")).textContent).toBe(
      "General"
    );
    expect(screen.getByTestId("moe-file-offer-deck-type-suggested").textContent).toBe(
      "Moe suggests Board paper·Use it"
    );
    expect(puts).toEqual([]);
    // Accepted: it is the card's type, saved as any pick is, and no longer a suggestion.
    fireEvent.click(screen.getByTestId("moe-file-offer-deck-type-use"));
    expect(screen.getByTestId("moe-file-offer-deck-type-name").textContent).toBe("Board paper");
    expect(screen.queryByTestId("moe-file-offer-deck-type-suggested")).toBeNull();
    await act(() => flushCardSaves());
    expect(puts.at(-1)).toMatchObject({ deckType: "board-paper" });
  });

  it("3.5.5 · the reader line: Change opens it in place, the card saves it, and Make plans the deck for it", async () => {
    const reader = {
      id: "reader",
      label: "Who reads it",
      options: ["the category director"],
      picked: "the category director",
    };
    const server = cardServer(deck({ questions: [reader] }));
    const puts: unknown[] = [];
    const started: unknown[] = [];
    routes({
      ...server.routes,
      "PUT /moe/files/offers/of1/card": (body: unknown) => {
        puts.push(body);
        return server.routes["PUT /moe/files/offers/of1/card"]!(body);
      },
      "POST /moe/files/jobs": (body) => {
        started.push(body);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    // The reader is the card's own line, with Change (was: a plain "For …" line nobody could change).
    const line = await screen.findByTestId("moe-file-offer-reader");
    expect(line.textContent).toBe("For the category director·Change");
    expect(screen.queryByTestId("moe-file-offer-q-reader")).toBeNull();
    fireEvent.click(screen.getByTestId("moe-file-offer-reader-change"));
    const input = screen.getByTestId("moe-file-offer-reader-input") as HTMLTextAreaElement;
    expect(input.value).toBe("the category director");
    expect(line.textContent).toContain("Make slides plans the deck for this reader.");
    fireEvent.change(input, { target: { value: "the investment committee" } });
    fireEvent.click(screen.getByTestId("moe-file-offer-reader-input-done"));
    expect(screen.getByTestId("moe-file-offer-reader-name").textContent).toBe(
      "the investment committee"
    );
    await act(() => flushCardSaves());
    expect(puts.at(-1)).toMatchObject({ reader: "the investment committee" });
    // Make sends the reader as the card shows it: the job plans the deck for it.
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    await screen.findByTestId("moe-file-job-running");
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ answers: { reader: "the investment committee" } });
  });

  it("3.5.5 · a card offered with no reader offers to name one, and Make sends it", async () => {
    const server = cardServer(deck());
    const started: unknown[] = [];
    routes({
      ...server.routes,
      "POST /moe/files/jobs": (body) => {
        started.push(body);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const line = await screen.findByTestId("moe-file-offer-reader");
    expect(line.textContent).toBe("No reader named·Name the reader");
    fireEvent.click(screen.getByTestId("moe-file-offer-reader-change"));
    fireEvent.change(screen.getByTestId("moe-file-offer-reader-input"), {
      target: { value: "the board" },
    });
    fireEvent.click(screen.getByTestId("moe-file-offer-reader-input-done"));
    expect(line.textContent).toBe("For the board·Change");
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    await screen.findByTestId("moe-file-job-running");
    expect(started[0]).toMatchObject({ answers: { reader: "the board" } });
  });

  it("3.5.6 · the reader line reads as the cover's kicker: 'For the board', never 'For The board'; a name keeps its casing", async () => {
    const reader = (picked: string) => ({
      id: "reader",
      label: "Who reads it",
      options: [picked],
      picked,
    });
    const server = cardServer(deck({ questions: [reader("The board")] }));
    routes(server.routes);
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const line = await screen.findByTestId("moe-file-offer-reader");
    expect(line.textContent).toBe("For the board·Change");
    // Change still opens the words as they were given; only the line reads them mid-sentence.
    fireEvent.click(screen.getByTestId("moe-file-offer-reader-change"));
    expect((screen.getByTestId("moe-file-offer-reader-input") as HTMLTextAreaElement).value).toBe(
      "The board"
    );
  });

  it("3.5.6 · a reader that is a name keeps its casing on the line", async () => {
    routes(
      cardServer(
        deck({
          questions: [
            {
              id: "reader",
              label: "Who reads it",
              options: ["Ofgem's pricing team"],
              picked: "Ofgem's pricing team",
            },
          ],
        })
      ).routes
    );
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-reader")).textContent).toBe(
      "For Ofgem's pricing team·Change"
    );
  });

  it("no suggestion line when Moe named none, or the card's own type", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        deck({
          deckType: "general",
          deckTypeSuggested: "general",
          deckTypes: [
            { id: "board-paper", name: "Board paper", when: "A board must decide." },
            { id: "general", name: "General", when: "Any other deck." },
          ],
          deckTypeWords: {
            label: "Deck type",
            change: "Change",
            close: "Done",
            suggests: "Moe suggests {{name}}",
            use: "Use it",
          },
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-offer-deck-type");
    expect(screen.queryByTestId("moe-file-offer-deck-type-suggested")).toBeNull();
  });

  it("A · a long first outline has no Make slides at the top or the bottom", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        deck({
          firstOutline: true,
          outline: [1, 2, 3, 4, 5, 6].map((i) =>
            row(i, { from: {}, fromLabel: "Nothing named yet" })
          ),
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} onSend={() => true} />);
    await screen.findByTestId("moe-file-offer-research");
    expect(screen.queryByTestId("moe-file-offer-make-top")).toBeNull();
    expect(screen.queryByTestId("moe-file-offer-make")).toBeNull();
    expect(screen.queryByTestId("moe-file-offer-outline-held")).toBeNull();
  });

  it("A · shown outside a chat (no send), the sign-off waits; a turn still running keeps it live", async () => {
    routes({ "GET /moe/files/offers/of1": () => first() });
    const { unmount } = render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect(
      ((await screen.findByTestId("moe-file-offer-research")) as HTMLButtonElement).disabled
    ).toBe(true);
    unmount();
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} onSend={() => false} />);
    const link = (await screen.findByTestId("moe-file-offer-research")) as HTMLButtonElement;
    fireEvent.click(link);
    expect(link.disabled).toBe(false);
  });

  it("B1 · a researched row shows what stands behind it, a quiet note, and its places collapsed to a count", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        deck({
          outline: [
            row(1, {
              material: {
                figures: 2,
                tables: 1,
                series: 1,
                key: { written: "25,000", unit: null, period: "2025" },
              },
              message: "change",
            }),
            row(2, {
              material: { figures: 5, tables: 0, series: 0 },
              message: "ranking",
              note: "The material has 5 figures; the title names none.",
            }),
            row(3, {
              material: { figures: 0, tables: 0, series: 0 },
              from: { answers: [1], answerParts: [{ answer: 2, part: "Policy" }] },
              fromLabel: "From: answer 1 · answer 2, part “Policy”",
            }),
          ],
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const meta = await screen.findAllByTestId("moe-file-offer-outline-material");
    expect(meta.map((m) => m.textContent)).toEqual([
      // Pass 2: in the analyst's words; the kind of point ("trend", "ranking") is the planner's, not the card's.
      "25,000 (2025) · 2 figures · a table to chart",
      "5 figures",
      "no figures yet",
    ]);
    // The key figure leads, in bold, as its source wrote it; no planned chart is named before Start.
    expect(screen.getByTestId("moe-file-offer-outline-key").textContent).toBe("25,000");
    expect(screen.getByTestId("moe-file-offer-outline-note").textContent).toContain(
      "The material has 5 figures; the title names none."
    );
    // A note never holds Make slides.
    expect((screen.getByTestId("moe-file-offer-make") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId("moe-file-offer-outline-held")).toBeNull();
    // One place is named; several collapse to a count that opens.
    expect(screen.getAllByTestId("moe-file-offer-outline-from")).toHaveLength(2);
    const more = screen.getByTestId("moe-file-offer-outline-from-more");
    expect(more.textContent).toBe("From 2 sources ▸");
    fireEvent.click(more);
    expect(screen.getAllByTestId("moe-file-offer-outline-from")[2]!.textContent).toBe(
      "From: answer 1 · answer 2, part “Policy”"
    );
    // Under five rows, Make slides is at the bottom only.
    expect(screen.queryByTestId("moe-file-offer-make-top")).toBeNull();
  });

  it("B2 · six rows with a flag and a note: the flag holds Make slides at the top and bottom, said once", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        deck({
          outline: [1, 2, 3, 4, 5, 6].map((i) =>
            i === 6
              ? row(i, {
                  from: {},
                  fromLabel: "Nothing named yet",
                  flag: "Nothing to draw on yet: remove it, or ask Moe to write it.",
                })
              : row(i, {
                  material: { figures: 4, tables: 0, series: 0 },
                  ...(i === 4 ? { note: "The material has 4 figures; the title names none." } : {}),
                })
          ),
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const top = (await screen.findByTestId("moe-file-offer-make-top")) as HTMLButtonElement;
    expect(top.textContent).toBe("Make slides");
    expect(top.disabled).toBe(true);
    expect((screen.getByTestId("moe-file-offer-make") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("moe-file-offer-outline-held").textContent).toBe("waits for slide 7");
    expect(screen.getAllByTestId("moe-file-offer-outline-flag")).toHaveLength(1);
    // The flagged row says its flag alone: no material line and no From under it.
    const flagged = screen.getAllByTestId("moe-file-offer-outline-row")[5]!;
    expect(flagged.querySelector('[data-testid="moe-file-offer-outline-material"]')).toBeNull();
    expect(flagged.querySelector('[data-testid="moe-file-offer-outline-from"]')).toBeNull();
    fireEvent.click(screen.getAllByTestId("moe-file-offer-outline-remove")[5]!);
    expect(top.disabled).toBe(false);
  });

  it("a row dragged by its handle lands where it is dropped, and Start sends the new order and the one sentence", async () => {
    const started: Record<string, unknown>[] = [];
    const server = cardServer(deck({ thesis: "Moe's one sentence" }));
    routes({
      ...server.routes,
      "POST /moe/files/jobs": (body) => {
        started.push(body as Record<string, unknown>);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const rowsNow = () => screen.getAllByTestId("moe-file-offer-outline-row");
    await screen.findAllByTestId("moe-file-offer-outline-row");
    fireEvent.mouseDown(screen.getAllByTestId("moe-file-offer-outline-grip")[2]!);
    expect(rowsNow()[2]!.getAttribute("draggable")).toBe("true");
    fireEvent.dragOver(rowsNow()[0]!);
    expect(rowsNow()[0]!.dataset.drop).toBe("true");
    fireEvent.drop(rowsNow()[0]!);
    expect(rowsNow().map((r) => r.dataset.row)).toEqual(["r3", "r1", "r2"]);
    // Numbers follow the deck's order: the cover is 1.
    expect(rowsNow()[0]!.textContent).toContain("2");
    fireEvent.click(screen.getByTestId("moe-file-offer-thesis-edit"));
    fireEvent.change(screen.getByTestId("moe-file-offer-thesis-input"), {
      target: { value: "  The analyst's   one sentence " },
    });
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    await screen.findByTestId("moe-file-job-running");
    expect(started[0]!.outline).toEqual([
      { id: "r3", title: "Point 4 as a full sentence that wraps rather than being cut off" },
      { id: "r1", title: "Point 2 as a full sentence that wraps rather than being cut off" },
      { id: "r2", title: "Point 3 as a full sentence that wraps rather than being cut off" },
    ]);
    expect(started[0]!.thesis).toBe("The analyst's one sentence");
    expect(started[0]!.cardVersion).toBe(server.now().cardVersion);
  });

  it("with no one sentence there is no line, and Start sends none", async () => {
    const started: Record<string, unknown>[] = [];
    routes({
      "GET /moe/files/offers/of1": () => deck(),
      "POST /moe/files/jobs": (body) => {
        started.push(body as Record<string, unknown>);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    await screen.findAllByTestId("moe-file-offer-outline-row");
    expect(screen.queryByTestId("moe-file-offer-thesis")).toBeNull();
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    await screen.findByTestId("moe-file-job-running");
    expect(started[0]).not.toHaveProperty("thesis");
  });
});

describe("FileOfferView — card edits are saved as they are made (S6: no path loses them)", () => {
  type Row = NonNullable<FileOffer["outline"]>[number];
  const row = (i: number): Row => ({
    id: `r${i}`,
    title: `Point ${i + 1} as a sentence`,
    from: { answers: [1] },
    fromLabel: "From: answer 1",
  });
  const deck = () =>
    offer({
      documentId: null,
      documentTitle: "Pods",
      title: "Pods",
      units: "4 slides",
      questions: [],
      partsWithMaterial: 0,
      partsTotal: 0,
      thesis: "Moe's one sentence",
      outline: [row(1), row(2), row(3)],
      cardVersion: 0,
    });
  const shownRows = () =>
    screen.getAllByTestId("moe-file-offer-outline-row").map((r) => r.dataset.row);
  /** A reload, another device, a collaborator opening the chat: a fresh page reads the card from the server. */
  const reload = () => {
    cleanup();
    clearFilePolls();
    useFileJobsStore.setState({ offers: {}, jobs: {} });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
  };

  it("edit → reload → still edited: a removal and a move save at once, a retitle once typing stops", async () => {
    const server = cardServer(deck());
    routes(server.routes);
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    await screen.findAllByTestId("moe-file-offer-outline-row");
    fireEvent.click(screen.getAllByTestId("moe-file-offer-outline-remove")[1]!);
    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0]).toMatchObject({
      cardVersion: 0,
      outline: [
        { id: "r1", title: "Point 2 as a sentence" },
        { id: "r3", title: "Point 4 as a sentence" },
      ],
      title: "Pods",
      thesis: "Moe's one sentence",
    });
    fireEvent.keyDown(screen.getAllByTestId("moe-file-offer-outline-grip")[1]!, { key: "ArrowUp" });
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1]!.cardVersion).toBe(1);
    fireEvent.click(screen.getAllByTestId("moe-file-offer-outline-edit")[0]!);
    fireEvent.change(screen.getByTestId("moe-file-offer-outline-title"), {
      target: { value: "Discounters first" },
    });
    // Typing waits for a pause, then saves on the version the move made.
    expect(server.puts).toHaveLength(2);
    await waitFor(() => expect(server.puts).toHaveLength(3), { timeout: 3000 });
    expect(server.puts[2]!.cardVersion).toBe(2);
    expect(cardSavesPending()).toBe(false);

    reload();
    await screen.findAllByTestId("moe-file-offer-outline-row");
    expect(shownRows()).toEqual(["r3", "r1"]);
    expect(screen.getAllByTestId("moe-file-offer-outline-text")[0]!.textContent).toBe(
      "Discounters first"
    );
    expect(screen.queryByTestId("moe-file-offer-card-note")).toBeNull();
  });

  it("a message right after an edit waits for its save (flushCardSaves): Moe reads the card as it was left", async () => {
    const server = cardServer(deck());
    routes(server.routes);
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    fireEvent.click((await screen.findAllByTestId("moe-file-offer-thesis-edit"))[0]!);
    fireEvent.change(screen.getByTestId("moe-file-offer-thesis-input"), {
      target: { value: "Private label wins" },
    });
    // Typed a moment ago: nothing sent yet, and a message would wait for it.
    expect(server.puts).toHaveLength(0);
    expect(cardSavesPending()).toBe(true);
    await act(() => flushCardSaves());
    expect(server.puts).toHaveLength(1);
    expect(server.now().thesis).toBe("Private label wins");
    expect(cardSavesPending()).toBe(false);
  });

  it("a card changed elsewhere refuses the save: the card shows the latest, and says the change wasn't saved", async () => {
    const server = cardServer(deck());
    routes(server.routes);
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    await screen.findAllByTestId("moe-file-offer-outline-row");
    // A collaborator removed row 1 a moment ago; this screen still shows version 0.
    server.changeElsewhere(["r2", "r3"]);
    fireEvent.click(screen.getAllByTestId("moe-file-offer-outline-remove")[2]!);
    await waitFor(() =>
      expect(screen.getByTestId("moe-file-offer-card-note").textContent).toContain(
        "changed somewhere else"
      )
    );
    // Read again: the collaborator's card, not this screen's older copy with its refused change.
    await waitFor(() => expect(shownRows()).toEqual(["r2", "r3"]));
    expect(server.now().cardVersion).toBe(1);
    // The next change is made on the latest version, and lands.
    fireEvent.click(screen.getAllByTestId("moe-file-offer-outline-remove")[0]!);
    await waitFor(() => expect(server.now().cardVersion).toBe(2));
    expect(screen.queryByTestId("moe-file-offer-card-note")).toBeNull();
  });

  it("Make from a screen whose card changed elsewhere is refused and the card is read again", async () => {
    const server = cardServer(deck());
    const started: Record<string, unknown>[] = [];
    routes({
      ...server.routes,
      "POST /moe/files/jobs": (body) => {
        const b = body as { cardVersion?: number };
        started.push(body as Record<string, unknown>);
        if (b.cardVersion !== server.now().cardVersion)
          throw {
            status: 409,
            body: { error: "card_changed", message: "This card was changed somewhere else." },
          };
        return job();
      },
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    await screen.findAllByTestId("moe-file-offer-outline-row");
    server.changeElsewhere(["r3"]);
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    expect((await screen.findByTestId("moe-file-offer-start-error")).textContent).toContain(
      "changed somewhere else"
    );
    expect(started[0]!.cardVersion).toBe(0);
    await waitFor(() => expect(shownRows()).toEqual(["r3"]));
  });
});

describe("FileOfferView — a change card's new slide says what it is made from (C3b)", () => {
  const change = (add: Partial<NonNullable<FileOffer["edit"]>["changes"][number]>) =>
    offer({
      documentId: null,
      documentTitle: "Law firms",
      units: "1 slide added",
      questions: [],
      partsWithMaterial: 0,
      partsTotal: 0,
      edit: {
        fileId: PPTX,
        changes: [
          { slide: 2, change: "Shorter headline" },
          { kind: "add", slide: 5, change: "the top players", headline: "Five firms lead", ...add },
        ],
      },
    });

  it("a new slide with material shows its From line, and the button is live", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        change({ from: { answers: [6] }, fromLabel: "From: the answer “Top players”" }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-change-from")).textContent).toBe(
      "From: the answer “Top players”"
    );
    expect(screen.queryByTestId("moe-file-offer-change-flag")).toBeNull();
    expect(screen.queryByTestId("moe-file-offer-change-held")).toBeNull();
    expect((screen.getByTestId("moe-file-offer-make") as HTMLButtonElement).disabled).toBe(false);
  });

  it("a new slide drawn from a part of an earlier answer says which part, as an outline row does (6 Nov)", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        change({
          from: { answerParts: [{ answer: 1, part: "The top players" }] },
          fromLabel: "From: answer 1, part “The top players”",
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-change-from")).textContent).toBe(
      "From: answer 1, part “The top players”"
    );
    expect(screen.queryByTestId("moe-file-offer-change-flag")).toBeNull();
    expect((screen.getByTestId("moe-file-offer-make") as HTMLButtonElement).disabled).toBe(false);
  });

  it("chat-copy-1: a new slide with nothing behind it is one line; one status line says Moe's step; no button, Not now stays", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        change({
          fromLabel: "Nothing named yet",
          flag: "Nothing to draw on yet: Moe writes what this slide shows first.",
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-change-held")).textContent).toBe(
      "The new slide has nothing to draw on yet: Moe writes what it shows before the deck can change."
    );
    // The row is its point alone: no "Nothing named yet", no flag of its own, never "ask Moe".
    expect(screen.queryByTestId("moe-file-offer-change-flag")).toBeNull();
    expect(screen.queryByTestId("moe-file-offer-change-from")).toBeNull();
    expect(screen.getByTestId("moe-file-offer").textContent).not.toMatch(/ask Moe|Nothing named/);
    const rows = screen.getAllByTestId("moe-file-offer-change");
    expect(rows.map((r) => r.getAttribute("data-flagged"))).toEqual([null, "true"]);
    expect(rows[1]!.textContent).toBe("Five firms lead");
    // A button that can't act is not shown at all.
    expect(screen.queryByTestId("moe-file-offer-make")).toBeNull();
    expect((screen.getByTestId("moe-file-offer-not-now") as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  it("chat-copy-1 (walk 8 Dec, extend to 25): new slides after one slide are grouped under one line, one line each", async () => {
    const adds = ["A rises", "B falls", "C holds"].map((h, k) => ({
      kind: "add" as const,
      slide: k < 2 ? 3 : 6,
      change: h,
      headline: h,
      from: {},
      fromLabel: "Nothing named yet",
      flag: "Nothing to draw on yet: Moe writes what this slide shows first.",
      seen: k < 2 ? "Add 2 slides after 3 · “Demand waits.”" : "Add a slide after 6 · “Backlog”",
    }));
    routes({
      "GET /moe/files/offers/of1": () =>
        offer({
          documentId: null,
          documentTitle: "NUH",
          units: "3 slides added",
          questions: [],
          partsWithMaterial: 0,
          partsTotal: 0,
          edit: { fileId: PPTX, changes: [adds[0]!, adds[2]!, adds[1]!] },
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const groups = await screen.findAllByTestId("moe-file-offer-change-adds");
    expect(groups).toHaveLength(2);
    // After 3 first (where its first new slide is), its two new slides in their order; then after 6.
    expect(within(groups[0]!).getByTestId("moe-file-offer-change-slide").textContent).toBe(
      "Add 2 slides after 3 · “Demand waits.”:"
    );
    expect(
      within(groups[0]!)
        .getAllByTestId("moe-file-offer-change")
        .map((r) => r.textContent)
    ).toEqual(["A rises", "B falls"]);
    expect(
      within(groups[1]!)
        .getAllByTestId("moe-file-offer-change")
        .map((r) => r.textContent)
    ).toEqual(["C holds"]);
    expect(screen.getByTestId("moe-file-offer-change-held").textContent).toBe(
      "The 3 new slides have nothing to draw on yet: Moe writes what they show before the deck can change."
    );
    expect(screen.queryByTestId("moe-file-offer-make")).toBeNull();
  });

  it("chat-copy-1: some new slides ready and some not: the waiting ones are counted, the ready ones say what they draw on", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        offer({
          documentId: null,
          documentTitle: "NUH",
          units: "2 slides added",
          questions: [],
          partsWithMaterial: 0,
          partsTotal: 0,
          edit: {
            fileId: PPTX,
            changes: [
              {
                kind: "add",
                slide: 3,
                change: "A",
                headline: "A rises",
                from: { answers: [2] },
                fromLabel: "From: answer 2",
              },
              {
                kind: "add",
                slide: 3,
                change: "B",
                headline: "B falls",
                from: {},
                fromLabel: "Nothing named yet",
                flag: "Nothing to draw on yet: Moe writes what this slide shows first.",
              },
            ],
          },
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const held = await screen.findByTestId("moe-file-offer-change-held");
    expect(held.textContent).toBe(
      "1 of the new slides has nothing to draw on yet: Moe writes what it shows before the deck can change."
    );
    expect(screen.getByTestId("moe-file-offer-change-slide").textContent).toBe(
      "Add 2 slides after 3:"
    );
    expect(screen.getAllByTestId("moe-file-offer-change").map((r) => r.textContent)).toEqual([
      "A rises · From: answer 2",
      "B falls",
    ]);
    // The waiting one reads quieter than the ready one beside it.
    const rows = screen.getAllByTestId("moe-file-offer-change");
    expect(rows.map((r) => r.getAttribute("data-flagged"))).toEqual([null, "true"]);
    expect(rows[1]!.className).toContain("text-ink-medium");
    expect(rows[0]!.className).not.toContain("text-ink-medium");
  });

  it("chat-copy-1: a waiting new slide that names its material keeps its own note on its line", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        offer({
          documentId: null,
          documentTitle: "NUH",
          units: "2 slides added",
          questions: [],
          partsWithMaterial: 0,
          partsTotal: 0,
          edit: {
            fileId: PPTX,
            changes: [
              {
                kind: "add",
                slide: 3,
                change: "A",
                headline: "A rises",
                from: { files: ["d1"] },
                fromLabel: "From: Trust board papers",
                flag: "Moe hasn't read Trust board papers yet: Moe reads it first.",
              },
              {
                kind: "add",
                slide: 3,
                change: "B",
                headline: "B falls",
                from: {},
                fromLabel: "Nothing named yet",
                flag: "Nothing to draw on yet: Moe writes what this slide shows first.",
              },
            ],
          },
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const held = await screen.findByTestId("moe-file-offer-change-held");
    // The count is of the slides with nothing at all; the named one's own note says what it needs.
    expect(held.textContent).toBe(
      "1 of the new slides has nothing to draw on yet: Moe writes what it shows before the deck can change. The change waits for the new slides whose notes say what they still need."
    );
    expect(screen.getAllByTestId("moe-file-offer-change-flag").map((f) => f.textContent)).toEqual([
      "Moe hasn't read Trust board papers yet: Moe reads it first.",
    ]);
    expect(screen.getAllByTestId("moe-file-offer-change")[1]!.textContent).toBe("B falls");
    expect(screen.queryByTestId("moe-file-offer-make")).toBeNull();
  });
});

describe("FileOfferView — a change card names each slide by its headline (walk 5 Nov, Check A)", () => {
  it("each row says the slide as the newest saved file shows it; a row without one says its number", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        offer({
          documentId: null,
          documentTitle: "Cold chain",
          units: "slide 3 changed",
          questions: [],
          partsWithMaterial: 0,
          partsTotal: 0,
          edit: {
            fileId: PPTX,
            changes: [
              {
                slide: 3,
                change: "Change the title to Who runs the market",
                seen: "Slide 3 · “Snowman Logistics leads a fragmented market…”",
              },
              { kind: "remove", slide: 5, change: "", seen: "Remove slide 5 · “Reefer gap”" },
              { slide: 6, change: "Shorter" },
            ],
          },
        }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const named = await screen.findAllByTestId("moe-file-offer-change-slide");
    expect(named.map((n) => n.textContent)).toEqual([
      "Slide 3 · “Snowman Logistics leads a fragmented market…”:",
      "Remove slide 5 · “Reefer gap”",
      "Slide 6:",
    ]);
  });
});

describe("FileOfferView — a change names its material as a new slide does (walk 4 Nov, D)", () => {
  const card = (changes: NonNullable<FileOffer["edit"]>["changes"]) =>
    offer({
      documentId: null,
      documentTitle: "Cold chain",
      units: "slide 2 changed",
      questions: [],
      partsWithMaterial: 0,
      partsTotal: 0,
      edit: { fileId: PPTX, changes },
    });

  it("a change with material shows its From line, and the button is live", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        card([
          {
            slide: 2,
            change: "Use the 2025 figures",
            from: { answers: [4] },
            fromLabel: "From: the answer “Market size”",
          },
        ]),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-change-from")).textContent).toBe(
      "From: the answer “Market size”"
    );
    expect(screen.queryByTestId("moe-file-offer-change-held")).toBeNull();
    expect((screen.getByTestId("moe-file-offer-make") as HTMLButtonElement).disabled).toBe(false);
  });

  it("a change that waits (nothing behind it, or tiles with too few figures) holds the button", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        card([
          {
            slide: 2,
            change: "No figures, just the range",
            flag: "Slide 2 shows figures as tiles: say which figures to show.",
            waits: true,
          },
          {
            slide: 3,
            change: "Plainer",
            flag: "You added pictures or charts to slide 3: Moe can change its words, not its layout, so they stay.",
          },
        ]),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const flags = await screen.findAllByTestId("moe-file-offer-change-flag");
    expect(flags[0]!.textContent).toBe(
      "Slide 2 shows figures as tiles: say which figures to show."
    );
    const rows = screen.getAllByTestId("moe-file-offer-change");
    // The hand-layout line says something before Start, but never holds the button.
    expect(rows.map((r) => r.getAttribute("data-flagged"))).toEqual(["true", null]);
    expect(screen.getByTestId("moe-file-offer-change-held").textContent).toBe(
      "The change waits for slide 2, as its note says."
    );
    // chat-copy-1: no button while it waits; Not now stays.
    expect(screen.queryByTestId("moe-file-offer-make")).toBeNull();
    expect(screen.getByTestId("moe-file-offer-not-now")).toBeTruthy();
  });
});

describe("Looks (S5) · the look on the offer card and on the file card", () => {
  type Row = NonNullable<FileOffer["outline"]>[number];
  const row = (i: number): Row => ({
    id: `r${i}`,
    title: `Point ${i + 1}`,
    from: { answers: [1] },
    fromLabel: "From: answer 1",
  });
  const LOOKS = [
    {
      id: "classic",
      name: "Classic",
      when: "Most decks.",
      tags: ["calm"],
      swatches: ["#1f2a44", "#f5efe3"],
    },
    {
      id: "ledger",
      name: "Ledger",
      when: "Numbers first: a board or an investment committee.",
      tags: ["finance"],
      swatches: ["#0b3d2e", "#e8e2d0"],
    },
    { id: "monsoon", name: "Monsoon", when: "Warm and bold.", tags: ["bold"], swatches: [] },
  ];
  /** A new deck's offer with S4's look fields (not yet in FileOffer's type: read with a fallback). */
  const deckWithLooks = (over: Record<string, unknown> = {}) =>
    ({
      ...offer({
        documentId: null,
        title: "Coffee pods",
        units: "4 slides",
        questions: [],
        partsWithMaterial: 0,
        partsTotal: 0,
        outline: [row(1), row(2), row(3)],
        look: "classic",
      }),
      looks: LOOKS,
      ...over,
    }) as FileOffer;

  const withPuts = (first: FileOffer, extra: Record<string, (b: unknown) => unknown> = {}) => {
    const server = cardServer(first);
    const puts: Record<string, unknown>[] = [];
    routes({
      ...server.routes,
      "PUT /moe/files/offers/of1/card": (body: unknown) => {
        puts.push(body as Record<string, unknown>);
        return server.routes["PUT /moe/files/offers/of1/card"]!(body);
      },
      ...extra,
    });
    return puts;
  };

  it("an offer with one look (or none listed) shows no look line: nothing to choose", async () => {
    routes(cardServer(deckWithLooks({ looks: undefined })).routes);
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-offer-outline");
    expect(screen.queryByTestId("moe-file-offer-look")).toBeNull();
  });

  it("Style: Classic · Change opens the gallery; a pick shows, says the outline stays, is saved and goes with Make", async () => {
    const started: Record<string, unknown>[] = [];
    const puts = withPuts(deckWithLooks(), {
      "POST /moe/files/jobs": (body) => {
        started.push(body as Record<string, unknown>);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const line = await screen.findByTestId("moe-file-offer-look");
    expect(line.textContent).toBe("Style: Classic·Change");
    expect(screen.queryByTestId("moe-file-offer-look-keeps")).toBeNull();
    fireEvent.click(screen.getByTestId("moe-file-offer-look-change"));
    const gallery = await screen.findByTestId("moe-file-offer-look-gallery");
    expect(gallery.textContent).toContain("Numbers first: a board or an investment committee.");
    // The card's look is the one marked current.
    expect(
      screen
        .getAllByTestId("moe-file-offer-look-gallery-item")
        .find((b) => b.getAttribute("aria-checked") === "true")?.dataset.look
    ).toBe("classic");
    fireEvent.click(
      screen
        .getAllByTestId("moe-file-offer-look-gallery-item")
        .find((b) => b.dataset.look === "ledger")!
    );
    await waitFor(() => expect(screen.queryByTestId("moe-file-offer-look-gallery")).toBeNull());
    expect(screen.getByTestId("moe-file-offer-look-name").textContent).toBe("Ledger");
    expect(screen.getByTestId("moe-file-offer-look-keeps").textContent).toBe(
      "The outline stays as it is. Ledger changes how the slides are drawn."
    );
    await act(() => flushCardSaves());
    expect(puts.at(-1)).toMatchObject({ look: "ledger" });
    // Make sends the look the card shows, not the offer's own.
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    await screen.findByTestId("moe-file-job-running");
    expect(started[0]).toMatchObject({ look: "ledger" });
  });

  // Staging walk, 26 Nov: the action was only in the gallery the deck's Look menu opens.
  it("Change's gallery offers Use as workspace default, as the deck's Look menu does", async () => {
    useDocumentStore.setState({ workspaceId: "ws1" } as never);
    const patched: unknown[] = [];
    withPuts(deckWithLooks(), {
      "GET /workspaces/ws1": () => ({ id: "ws1", defaultLook: "ledger", role: "editor" }),
      "PATCH /workspaces/ws1": (body) => {
        patched.push(body);
        return {};
      },
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-offer-look-change"));
    await screen.findByTestId("moe-file-offer-look-gallery");
    fireEvent.click(await screen.findByRole("button", { name: "Use as workspace default" }));
    await waitFor(() => expect(patched).toEqual([{ defaultLook: "classic" }]));
  });

  // Staging walk, 26 Nov (defect 1): "Use my template" was only in the deck's Look menu and the file card's gallery,
  // so a template could only be brought after a first deck in another look.
  it("Change's gallery offers Use my template: the template read is listed, picked, saved and goes with Make", async () => {
    useDocumentStore.setState({ workspaceId: "ws1" } as never);
    const started: Record<string, unknown>[] = [];
    const tpl = "66666666-6666-4666-8666-666666666666";
    const puts = withPuts(deckWithLooks(), {
      "GET /workspaces/ws1": () => ({ id: "ws1", defaultLook: null, role: "editor" }),
      "GET /workspaces/ws1/documents": () => [
        { id: tpl, title: "Battery storage.pptx", format: "pptx" },
      ],
      "POST /workspaces/ws1/looks/from-template": () => ({
        look: {
          id: "ws-7",
          name: "Battery storage",
          when: "",
          tags: ["your-template"],
          swatches: ["#1c2430", "#ffffff", "#5a8f7b"],
        },
        checks: { fonts: [], contrastFixes: [], logo: false },
      }),
      "POST /moe/files/jobs": (body) => {
        started.push(body as Record<string, unknown>);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-offer-look-change"));
    const gallery = await screen.findByTestId("moe-file-offer-look-gallery");
    expect(gallery.querySelector("[data-testid=use-my-template]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use my template" }));
    fireEvent.click(await screen.findByRole("button", { name: "Battery storage.pptx" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use this style" }));
    await waitFor(() => expect(screen.queryByTestId("moe-file-offer-look-gallery")).toBeNull());
    expect(screen.getByTestId("moe-file-offer-look-name").textContent).toBe("Battery storage");
    await act(() => flushCardSaves());
    expect(puts.at(-1)).toMatchObject({ look: "ws-7" });
    // Opened again, the gallery lists it under Your templates.
    fireEvent.click(screen.getByTestId("moe-file-offer-look-change"));
    const items = await screen.findAllByTestId("moe-file-offer-look-gallery-item");
    expect(items.map((b) => b.dataset.look)).toContain("ws-7");
    fireEvent.keyDown(screen.getByTestId("moe-file-offer-look-gallery"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("moe-file-offer-look-gallery")).toBeNull());
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    await screen.findByTestId("moe-file-job-running");
    expect(started[0]).toMatchObject({ look: "ws-7" });
  });

  it("with no open workspace the gallery offers no Use my template (nowhere to keep the look)", async () => {
    withPuts(deckWithLooks());
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-offer-look-change"));
    await screen.findByTestId("moe-file-offer-look-gallery");
    expect(screen.queryByTestId("use-my-template")).toBeNull();
  });

  it("Moe's suggestion is a line with Use it: nothing changes until it is pressed; then it is the card's look", async () => {
    const puts = withPuts(deckWithLooks({ lookSuggested: "monsoon" }));
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-look-name")).textContent).toBe("Classic");
    expect(screen.getByTestId("moe-file-offer-look-suggested").textContent).toBe(
      "Moe suggests Monsoon·Use it"
    );
    expect(puts).toEqual([]);
    fireEvent.click(screen.getByTestId("moe-file-offer-look-use"));
    expect(screen.getByTestId("moe-file-offer-look-name").textContent).toBe("Monsoon");
    expect(screen.queryByTestId("moe-file-offer-look-suggested")).toBeNull();
    await act(() => flushCardSaves());
    expect(puts.at(-1)).toMatchObject({ look: "monsoon" });
    // In the gallery, Moe's pick is pinned first and marked.
    fireEvent.click(screen.getByTestId("moe-file-offer-look-change"));
    const items = await screen.findAllByTestId("moe-file-offer-look-gallery-item");
    expect(items[0]!.dataset.look).toBe("monsoon");
    expect(items[0]!.textContent).toContain("Moe's pick");
  });

  it("3.5.5: Moe's reason is shown after the look it is for, on his suggestion or on the card's own look", async () => {
    withPuts(
      deckWithLooks({
        lookSuggested: "monsoon",
        lookWhy: { look: "monsoon", why: "for a LinkedIn audience" },
      })
    );
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-look-name")).textContent).toBe("Classic");
    expect(screen.getByTestId("moe-file-offer-look-suggested").textContent).toBe(
      "Moe suggests Monsoon, for a LinkedIn audience·Use it"
    );
    // Taken, the reason goes with the look onto the card's line.
    fireEvent.click(screen.getByTestId("moe-file-offer-look-use"));
    expect(screen.getByTestId("moe-file-offer-look-name").textContent).toBe(
      "Monsoon, for a LinkedIn audience"
    );
  });

  it("3.5.5: Moe's reason on the card's own look goes once the analyst picks another", async () => {
    withPuts(
      deckWithLooks({ look: "monsoon", lookWhy: { look: "monsoon", why: "for a board pack" } })
    );
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-look-name")).textContent).toBe(
      "Monsoon, for a board pack"
    );
    fireEvent.click(screen.getByTestId("moe-file-offer-look-change"));
    const items = await screen.findAllByTestId("moe-file-offer-look-gallery-item");
    fireEvent.click(items.find((b) => b.dataset.look === "classic")!);
    await waitFor(() =>
      expect(screen.getByTestId("moe-file-offer-look-name").textContent).toBe("Classic")
    );
    expect(screen.queryByTestId("moe-file-offer-look-why")).toBeNull();
  });

  it("a card with no look picked saves none: Moe's (the offer's) stands, and Make sends the offer's look as before", async () => {
    const started: Record<string, unknown>[] = [];
    const puts = withPuts(deckWithLooks(), {
      "POST /moe/files/jobs": (body) => {
        started.push(body as Record<string, unknown>);
        return job();
      },
      "GET /moe/files/jobs/job1": () => job(),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    fireEvent.click((await screen.findAllByTestId("moe-file-offer-outline-remove"))[0]!);
    await act(() => flushCardSaves());
    expect(puts.at(-1)).not.toHaveProperty("look");
    fireEvent.click(screen.getByTestId("moe-file-offer-make"));
    await screen.findByTestId("moe-file-job-running");
    expect(started[0]).toMatchObject({ look: "classic" });
  });

  const DECK_DOC = "66666666-6666-4666-8666-666666666666";
  const builtDeck = (theme: string, v: 1 | 2 = 2) => ({
    kind: "simpleslides",
    v,
    theme,
    title: "Coffee pods",
    css: "",
    kit: { sha: "a".repeat(64) },
    slides: [
      {
        id: "s_cover",
        html: '<section class="ss-slide">Cover</section>',
        refs: [],
        charts: [],
        cover: { sentence: null, date: "25 November 2026" },
      },
      {
        id: "s_aaaa",
        html: '<section class="ss-slide"><h1 class="ss-title">Market grows</h1></section>',
        refs: [],
        charts: [],
        env: { title: "Market grows", html: "<p>Market grows</p>" },
        row: { title: "Market grows", settled: "Market grows", sources: [] },
      },
    ],
  });

  it("the file card after building: Style: Classic · Change style redraws the deck with the editor's look change", async () => {
    const patches: unknown[] = [];
    routes({
      "GET /moe/files/jobs/job1": () =>
        done({ deck: "simpleslides", documentId: DECK_DOC, fileName: "Coffee pods" }),
      "GET /documents/simpleslides/looks": () => LOOKS,
      [`GET /documents/${DECK_DOC}/simpleslides`]: () => ({
        version: 4,
        deck: builtDeck("classic"),
      }),
      [`PATCH /documents/${DECK_DOC}/simpleslides`]: (body) => {
        patches.push(body);
        return {
          version: 5,
          n: 2,
          line: "Style changed to Ledger. Words and figures are unchanged.",
          deck: builtDeck("ledger"),
        };
      },
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    const line = await screen.findByTestId("moe-file-card-look");
    expect(line.textContent).toBe("Style: Classic·Change style");
    fireEvent.click(screen.getByTestId("moe-file-card-look-change"));
    fireEvent.click(
      (await screen.findAllByTestId("moe-file-card-look-gallery-item")).find(
        (b) => b.dataset.look === "ledger"
      )!
    );
    await waitFor(() => expect(patches).toEqual([{ op: "look", look: "ledger", version: 4 }]));
    expect((await screen.findByTestId("moe-file-card-look-line")).textContent).toBe(
      "Style changed to Ledger. Words and figures are unchanged."
    );
    expect(screen.getByTestId("moe-file-card-look-name").textContent).toBe("Ledger");
  });

  it("27 Nov walk: after Change style on the file card, its pages are the deck's in the new look, not the job's", async () => {
    const page = (id: string, hidden = false) => ({
      id,
      html: `<section class="ss-slide"><h1 class="ss-title">${id}</h1></section>`,
      refs: [],
      charts: [],
      env: { title: id, html: `<p>${id}</p>` },
      row: { title: id, settled: id, sources: [] },
      ...(hidden ? { hidden: true } : {}),
    });
    let reads = 0;
    let pagesRead = 0;
    routes({
      "GET /moe/files/jobs/job1": () =>
        done({ deck: "simpleslides", documentId: DECK_DOC, fileName: "Coffee pods" }),
      "GET /moe/files/jobs/job1/pages": () => {
        pagesRead += 1;
        return builtDeck("classic");
      },
      "GET /documents/simpleslides/looks": () => LOOKS,
      [`GET /documents/${DECK_DOC}/simpleslides`]: () => {
        reads += 1;
        const d = builtDeck(reads > 1 ? "ledger" : "classic");
        // The deck as it is now has a slide more, and one hidden (left out of its pages).
        return {
          version: reads > 1 ? 5 : 4,
          deck:
            reads > 1 ? { ...d, slides: [...d.slides, page("s_bbbb"), page("s_cccc", true)] } : d,
        };
      },
      [`PATCH /documents/${DECK_DOC}/simpleslides`]: () => ({
        version: 5,
        n: 2,
        line: "Style changed to Ledger. Words and figures are unchanged.",
        deck: builtDeck("ledger"),
      }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getAllByTestId("moe-simpleslides-preview-page")).toHaveLength(2)
    );
    expect(pagesRead).toBe(1);
    await screen.findByTestId("moe-file-card-look-change");
    fireEvent.click(screen.getByTestId("moe-file-card-look-change"));
    fireEvent.click(
      (await screen.findAllByTestId("moe-file-card-look-gallery-item")).find(
        (b) => b.dataset.look === "ledger"
      )!
    );
    await screen.findByTestId("moe-file-card-look-line");
    await waitFor(() =>
      expect(screen.getAllByTestId("moe-simpleslides-preview-page")).toHaveLength(3)
    );
    expect(reads).toBe(2);
    expect(pagesRead).toBe(1);
  });

  it("the file card of a deck made before editing shows its look with the reason, and no Change style", async () => {
    routes({
      "GET /moe/files/jobs/job1": () =>
        done({ deck: "simpleslides", documentId: DECK_DOC, fileName: "Coffee pods" }),
      "GET /documents/simpleslides/looks": () => LOOKS,
      [`GET /documents/${DECK_DOC}/simpleslides`]: () => ({
        version: 4,
        deck: builtDeck("classic", 1),
      }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-card-look");
    expect(screen.queryByTestId("moe-file-card-look-change")).toBeNull();
    expect(screen.getByTestId("moe-file-card-look-v1")).toBeTruthy();
  });

  it("27 Nov rewalk: the same template read again on the file card replaces its look in the gallery, listed once", async () => {
    useDocumentStore.setState({ workspaceId: "ws1" } as never);
    const tpl = "77777777-7777-4777-8777-777777777777";
    const mine = (swatches: string[], name = "Battery storage") => ({
      id: "ws-7",
      name,
      when: "",
      tags: ["your-template"],
      swatches,
    });
    routes({
      "GET /moe/files/jobs/job1": () =>
        done({ deck: "simpleslides", documentId: DECK_DOC, fileName: "Coffee pods" }),
      "GET /documents/simpleslides/looks": () => LOOKS,
      "GET /workspaces/ws1/looks": () => ({ looks: [mine(["#ffffff", "#111111"])] }),
      "GET /workspaces/ws1/documents": () => [
        { id: tpl, title: "Battery storage.pptx", format: "pptx" },
      ],
      "POST /workspaces/ws1/looks/from-template": () => ({
        look: mine(["#1c2430", "#ffffff", "#5a8f7b"], "Battery storage v2"),
        checks: { fonts: [], contrastFixes: [], logo: false },
        updated: true,
      }),
      [`GET /documents/${DECK_DOC}/simpleslides`]: () => ({
        version: 4,
        deck: builtDeck("classic"),
      }),
    });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("moe-file-card-look-change"));
    const before = (await screen.findAllByTestId("moe-file-card-look-gallery-item")).filter(
      (b) => b.dataset.look === "ws-7"
    );
    expect(before).toHaveLength(1);
    expect(within(before[0]!).getByTestId("look-swatches").children).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Use my template" }));
    fireEvent.click(await screen.findByRole("button", { name: "Battery storage.pptx" }));
    expect((await screen.findByTestId("use-my-template-updated")).textContent).toMatch(
      /Updated your style from this file\. Decks already made in it keep the style they were made with\./
    );
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    const after = screen
      .getAllByTestId("moe-file-card-look-gallery-item")
      .filter((b) => b.dataset.look === "ws-7");
    expect(after).toHaveLength(1);
    expect(after[0]!.textContent).toContain("Battery storage v2");
    expect(within(after[0]!).getByTestId("look-swatches").children).toHaveLength(3);
    useDocumentStore.setState({ workspaceId: null } as never);
  });

  it("a built PPTX file has no look line", async () => {
    routes({ "GET /moe/files/jobs/job1": () => done() });
    render(<FileJobView jobId="job1" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-card");
    expect(screen.queryByTestId("moe-file-card-look")).toBeNull();
  });
});

describe("deck-progress: a deck card says about how long it takes before Start", () => {
  const pace = { baseSeconds: 120, perSlideSeconds: 20, low: 0.85, high: 1.15 };
  const rows = [1, 2, 3, 4].map((i) => ({
    id: `r${i}`,
    title: `Point ${i}`,
    from: { answers: [1] },
    fromLabel: "From: answer 1",
  }));

  it("a new deck: for the slides the card shows (the cover included), above Make, lower when a row goes", async () => {
    routes({
      "GET /moe/files/offers/of1": () =>
        offer({
          documentId: null,
          title: "EV charging",
          questions: [],
          partsWithMaterial: 0,
          partsTotal: 0,
          outline: rows,
          pace,
        }),
      "PATCH /moe/files/offers/of1/card": () => ({ v: 1 }),
    });
    render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    const line = await screen.findByTestId("moe-file-offer-estimate");
    // 120 + 20 × 5 = 220 s.
    expect(line.textContent).toBe("About 3-4 minutes for 5 slides.");
    const make = screen.getByTestId("moe-file-offer-make");
    expect(line.compareDocumentPosition(make) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getAllByTestId("moe-file-offer-outline-remove")[0]!);
    expect(screen.getByTestId("moe-file-offer-estimate").textContent).toBe(
      "About 3-4 minutes for 4 slides."
    );
  });

  it("a change: for its new and changed slides; an older server's card says nothing", async () => {
    const change = (p?: typeof pace) =>
      offer({
        documentId: null,
        documentTitle: "NUH deck",
        questions: [],
        partsWithMaterial: 0,
        partsTotal: 0,
        edit: {
          fileId: "f1",
          changes: Array.from({ length: 14 }, (_, i) => ({
            kind: "add" as const,
            slide: 11 + i,
            change: `New slide ${i + 1}`,
          })),
        },
        ...(p ? { pace: p } : {}),
      });
    routes({ "GET /moe/files/offers/of1": () => change(pace) });
    const { unmount } = render(<FileOfferView offerId="of1" onOpen={vi.fn()} />);
    expect((await screen.findByTestId("moe-file-offer-estimate")).textContent).toBe(
      "About 6-8 minutes for 14 new slides."
    );
    unmount();
    routes({ "GET /moe/files/offers/of2": () => ({ ...change(), offerId: "of2" }) });
    render(<FileOfferView offerId="of2" onOpen={vi.fn()} />);
    await screen.findByTestId("moe-file-offer-changes");
    expect(screen.queryByTestId("moe-file-offer-estimate")).toBeNull();
  });
});
