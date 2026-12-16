// @vitest-environment jsdom

/**
 * Joshua's decision (20 Oct): offers and filings copied into a branch are read-only. Start, Stop, Try again, Next and
 * a filing's Undo act on the chat they were made in, so a card from another chat shows what it is with none of them;
 * Moe makes it again in the branch on request. In their own chat the same cards keep every button.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { FileOffer, Filing } from "@simplesurface/shared";
import { FileOfferView, isFromAnotherChat } from "../files/file-offer";
import { FilingView, type FilingHandlers } from "../filing/filing-view";
import { useFileJobsStore } from "@/lib/file-jobs-store";

const PARENT = "11111111-1111-4111-8111-111111111111";
const BRANCH = "22222222-2222-4222-8222-222222222222";

const offer = (threadId: string): FileOffer => ({
  offerId: "offer-1",
  threadId,
  format: "pptx",
  documentId: "33333333-3333-4333-8333-333333333333",
  documentTitle: "EV market",
  units: "about 8 slides",
  balanceUsd: null,
  questions: [],
  partsWithMaterial: 3,
  partsTotal: 3,
  alternatives: [],
  blocked: null,
  status: "open",
  jobId: null,
});

const filing = (threadId: string): Filing => ({
  id: `fil-${threadId}-00000001`,
  threadId,
  documentId: "33333333-3333-4333-8333-333333333333",
  documentTitle: "EV market",
  createdReport: false,
  versionId: null,
  entries: [
    {
      changeId: "c1",
      where: "2 · Market size",
      sid: null,
      kind: "added_to_part",
      what: "",
    },
  ],
  question: null,
  offPlan: null,
  next: [],
  notFiled: null,
  undone: false,
  costUsd: 0,
  createdAt: "2026-10-20T10:00:00Z",
});

const noop = () => {};
const handlers: FilingHandlers = {
  onShow: noop,
  onUndo: noop,
  onRetry: noop,
  onAnswerQuestion: noop,
  onAnswerOffPlan: noop,
  onAddAsPart: noop,
  onPickNext: noop,
  onNudgeLink: noop,
};

afterEach(() => {
  cleanup();
  useFileJobsStore.setState({ offers: {}, jobs: {} });
});

describe("cards copied into a branch", () => {
  it("knows another chat's card", () => {
    expect(isFromAnotherChat(PARENT, BRANCH)).toBe(true);
    expect(isFromAnotherChat(BRANCH, BRANCH)).toBe(false);
    expect(isFromAnotherChat(PARENT, null)).toBe(false);
  });

  it("shows an open offer from the parent chat with no Start", () => {
    useFileJobsStore.setState({ offers: { "offer-1": { offer: offer(PARENT), answers: {} } } });
    render(<FileOfferView offerId="offer-1" onOpen={noop} chatId={BRANCH} />);
    expect(screen.getByTestId("moe-file-offer-readonly").textContent).toContain(
      "From the chat this one was branched from. Ask Moe here to make it again."
    );
    expect(screen.queryByTestId("moe-file-offer")).toBeNull();
    expect(screen.queryByText("Make slides")).toBeNull();
  });

  it("shows the parent's offer as from the parent even after the parent closed it", () => {
    useFileJobsStore.setState({
      offers: { "offer-1": { offer: { ...offer(PARENT), status: "declined" }, answers: {} } },
    });
    render(<FileOfferView offerId="offer-1" onOpen={noop} chatId={BRANCH} />);
    expect(screen.getByTestId("moe-file-offer-readonly")).toBeTruthy();
    expect(screen.queryByTestId("moe-file-offer-dismissed")).toBeNull();
  });

  it("keeps Start on the offer in its own chat", () => {
    useFileJobsStore.setState({ offers: { "offer-1": { offer: offer(BRANCH), answers: {} } } });
    render(<FileOfferView offerId="offer-1" onOpen={noop} chatId={BRANCH} />);
    expect(screen.getByTestId("moe-file-offer")).toBeTruthy();
    expect(screen.queryByTestId("moe-file-offer-readonly")).toBeNull();
  });

  it("shows a filing from the parent chat with Show but no Undo", () => {
    render(
      <FilingView
        state={{ kind: "filed", key: "k1", filing: filing(PARENT) }}
        handlers={handlers}
        chatId={BRANCH}
      />
    );
    expect(screen.getByTestId("moe-filed-line").textContent).toContain("Added to Market size");
    expect(screen.getByTestId("moe-filed-show")).toBeTruthy();
    expect(screen.queryByTestId("moe-filed-undo")).toBeNull();
  });

  it("keeps Undo on a filing in its own chat", () => {
    render(
      <FilingView
        state={{ kind: "filed", key: "k1", filing: filing(BRANCH) }}
        handlers={handlers}
        chatId={BRANCH}
      />
    );
    expect(screen.getByTestId("moe-filed-undo")).toBeTruthy();
  });
});
