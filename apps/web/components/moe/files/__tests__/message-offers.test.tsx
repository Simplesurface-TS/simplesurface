// @vitest-environment jsdom

/**
 * The offers under one answer (edit walk, 4 Nov: "the card is up", and no card showed). Every offer the answer holds is
 * drawn, so a second card that replaced the first is the one seen; a `same` result points to the open card above, and
 * draws the card itself when no answer above draws it. The API is mocked at `apiFetch`, so the real store reads.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FileOffer } from "@simplesurface/shared";
import type * as ApiLib from "@/lib/api";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof ApiLib;
  return {
    ...actual,
    apiFetch: (path: string, opts?: RequestInit) => fetchMock(path, opts),
    getActiveClerkToken: vi.fn(async () => "test-token"),
  };
});

import { CARD_ABOVE, MessageOffers } from "../message-offers";
import { clearFilePolls, useFileJobsStore } from "@/lib/file-jobs-store";

const DECK = "55555555-5555-4555-8555-555555555555";

function changeCard(over: Partial<FileOffer> = {}): FileOffer {
  return {
    offerId: "of1",
    threadId: "r1",
    format: "pptx",
    documentId: null,
    documentTitle: "Cold chain",
    units: null,
    balanceUsd: 4.82,
    questions: [],
    partsWithMaterial: 0,
    partsTotal: 0,
    alternatives: [],
    blocked: null,
    status: "open",
    jobId: null,
    edit: { fileId: DECK, changes: [{ kind: "change", slide: 2, change: "Say the range" }] },
    ...over,
  } as FileOffer;
}

function routes(offers: Record<string, FileOffer>) {
  fetchMock.mockImplementation(async (path: string) => {
    const id = /^\/moe\/files\/offers\/(.+)$/.exec(path)?.[1];
    if (id && offers[id]) return offers[id];
    throw new Error(`unexpected ${path}`);
  });
}

const shared = { onOpen: vi.fn(), superseded: false, reportEmptied: false, chatId: "r1" };

beforeEach(() => {
  fetchMock.mockReset();
  clearFilePolls();
  useFileJobsStore.setState({ offers: {}, jobs: {} });
});
afterEach(() => {
  cleanup();
  clearFilePolls();
});

describe("the offers under one answer", () => {
  it("offer 1 replaced by offer 2 on the same answer: offer 2's card shows", async () => {
    routes({
      of1: changeCard({ status: "replaced" }),
      of2: changeCard({
        offerId: "of2",
        edit: {
          fileId: DECK,
          changes: [{ kind: "change", slide: 2, change: "Only the takeaway" }],
        },
      }),
    });
    render(
      <MessageOffers
        offerIds={["of1", "of2"]}
        pointerIds={[]}
        cardShown={() => false}
        {...shared}
      />
    );
    expect(await screen.findByText("Change slides")).toBeTruthy();
    expect(screen.getAllByTestId("moe-file-offer")).toHaveLength(1);
    expect(screen.getByText("Only the takeaway")).toBeTruthy();
    expect(screen.queryByText("Say the range")).toBeNull();
  });

  it("two open cards of different files on one answer: both show", async () => {
    routes({
      of1: changeCard(),
      of3: changeCard({
        offerId: "of3",
        format: "xlsx",
        edit: undefined,
        documentTitle: "Pod prices",
        units: "a workbook",
      }),
    });
    render(
      <MessageOffers
        offerIds={["of1", "of3"]}
        pointerIds={[]}
        cardShown={() => false}
        {...shared}
      />
    );
    expect(await screen.findByText("Change slides")).toBeTruthy();
    expect(await screen.findByText("Make the spreadsheet")).toBeTruthy();
  });

  it("a `same` result: a link under the new answer brings the open card above into view, and no second card", async () => {
    routes({ of1: changeCard() });
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    render(
      <>
        <MessageOffers offerIds={["of1"]} pointerIds={[]} cardShown={() => false} {...shared} />
        <MessageOffers offerIds={[]} pointerIds={["of1"]} cardShown={() => true} {...shared} />
      </>
    );
    const link = await screen.findByRole("button", { name: CARD_ABOVE });
    expect(screen.getAllByTestId("moe-file-offer")).toHaveLength(1);
    fireEvent.click(link);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled.mock.contexts[0]).toBe(
      screen.getByTestId("moe-file-offer").closest("[data-offer-id]")
    );
  });

  it("a pointer to a card no answer above draws: the card is drawn under the pointer, never nothing", async () => {
    routes({ of1: changeCard() });
    render(
      <MessageOffers offerIds={[]} pointerIds={["of1"]} cardShown={() => false} {...shared} />
    );
    expect(await screen.findByText("Change slides")).toBeTruthy();
    expect(screen.queryByRole("button", { name: CARD_ABOVE })).toBeNull();
  });

  it("a pointer to a card since started, declined or replaced shows nothing", async () => {
    routes({
      of1: changeCard({ status: "started", jobId: "job1" }),
      of2: changeCard({ offerId: "of2", status: "replaced" }),
    });
    render(
      <MessageOffers offerIds={[]} pointerIds={["of1", "of2"]} cardShown={() => true} {...shared} />
    );
    await waitFor(() => expect(useFileJobsStore.getState().offers.of2?.offer).toBeTruthy());
    await waitFor(() => expect(useFileJobsStore.getState().offers.of1?.offer).toBeTruthy());
    expect(screen.queryByRole("button", { name: CARD_ABOVE })).toBeNull();
    expect(screen.queryByTestId("moe-file-offer")).toBeNull();
  });
});
