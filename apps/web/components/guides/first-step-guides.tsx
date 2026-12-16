"use client";

/**
 * First-step guides (Comms): three small cards, each shown in place, once, to someone who hasn't done the thing yet.
 * Each has "Got it" (gone for good, on every device) and a link to its help page. They sit in the flow of the page:
 * never over the composer or an answer, and no tour.
 *
 *   FirstQuestionGuide  under the opening line of an empty Moe chat: one line and one example that fills the box
 *                       (it never sends). Not for Can view, who has no composer.
 *   SimpledocGuide      under the newest answer that could go into a simpledoc (the caller decides that).
 *   InviteGuide         in the sidebar of a workspace whose owner is alone in it, while working with colleagues is on.
 *
 * Whether each may show: lib/guides.ts (the server's record, fail closed).
 */

import type { ReactNode } from "react";
import { useEffect } from "react";
import { useCollab } from "@/lib/collab/use-collab";
import { useMyCollab, useWorkspacePeople } from "@/lib/collab/people";
import { useCollabStore } from "@/lib/collab/store";
import { markGuideDone, useGuide } from "@/lib/guides";
import { useCollabViewOnly } from "@/components/collab/team";
import { HELP_SLUGS, helpHref, type HelpSlug } from "@/components/help/help-link";

export const GUIDE_COPY = {
  gotIt: "Got it",
  more: "More in Help",
  firstQuestion: {
    title: "Ask your first question",
    line: "Ask in plain words and say who the answer is for. Moe searches, reads and cites its sources. Try:",
    example:
      "What is driving coffee prices this year? The main growing countries against world prices.",
  },
  simpledoc: {
    title: "Keep this answer",
    line: "The simpledoc is this workspace's live document. Press Add to simpledoc under an answer and Moe puts it in the right part, with its sources. Show and Undo appear on the line it leaves.",
  },
  invite: {
    title: "Work on this with a colleague",
    line: "Add someone by email: they can edit and ask Moe, or just view.",
    action: "Add someone",
  },
} as const;

const LINK =
  "font-medium text-accent-amber-dark hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 rounded-sm";

function GuideCard({
  testId,
  title,
  help,
  onGotIt,
  children,
  actions,
}: {
  testId: string;
  title: string;
  help: HelpSlug;
  onGotIt: () => void;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <aside
      data-testid={testId}
      aria-label={title}
      className="rounded-md border border-paper-parchment bg-paper-white px-3 py-2.5 text-[12.5px] leading-relaxed text-ink-dark"
    >
      <p className="font-semibold text-ink-black">{title}</p>
      <div className="mt-0.5">{children}</div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        {actions}
        <button type="button" data-testid={`${testId}-got-it`} onClick={onGotIt} className={LINK}>
          {GUIDE_COPY.gotIt}
        </button>
        <a href={helpHref(help)} target="_blank" rel="noopener" className={LINK}>
          {GUIDE_COPY.more}
        </a>
      </div>
    </aside>
  );
}

/** (a) An empty Moe chat. `onTry` puts the example in the box; it never sends. */
export function FirstQuestionGuide({ onTry }: { onTry: (text: string) => void }) {
  const viewOnly = useCollabViewOnly();
  const { show, dismiss } = useGuide("first-question", !viewOnly);
  if (!show) return null;
  const c = GUIDE_COPY.firstQuestion;
  return (
    <div className="mt-3">
      <GuideCard
        testId="guide-first-question"
        title={c.title}
        help={HELP_SLUGS.askingMoe}
        onGotIt={dismiss}
      >
        <p>{c.line}</p>
        <button
          type="button"
          data-testid="guide-first-question-example"
          onClick={() => onTry(c.example)}
          className="mt-1.5 block w-full rounded-md border border-paper-parchment bg-paper-cream px-2.5 py-1.5 text-left text-ink-dark transition-colors duration-fast hover:bg-paper-sand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
        >
          {c.example}
        </button>
      </GuideCard>
    </div>
  );
}

/** (b) Under the newest answer that has "Add to simpledoc". Not for Can view, who changes nothing. */
export function SimpledocGuide() {
  const viewOnly = useCollabViewOnly();
  const { show, dismiss } = useGuide("simpledoc", !viewOnly);
  if (!show) return null;
  return (
    <div className="mt-2">
      <GuideCard
        testId="guide-simpledoc"
        title={GUIDE_COPY.simpledoc.title}
        help={HELP_SLUGS.addingToSimpledoc}
        onGotIt={dismiss}
      >
        <p>{GUIDE_COPY.simpledoc.line}</p>
      </GuideCard>
    </div>
  );
}

/** (c) The owner alone in a workspace (no one else, no open invite), while working with colleagues is on. */
export function InviteGuide() {
  const collab = useCollab();
  const me = useMyCollab(collab !== null);
  const people = useWorkspacePeople(me.workspaceId, collab !== null)?.data?.people ?? null;
  const owner = me.role === "owner";
  // Someone else is in (or invited to) a workspace I own: I have invited a colleague.
  const invited = owner && people !== null && people.length > 1;
  useEffect(() => {
    if (invited) markGuideDone("invite");
  }, [invited]);
  const { show, dismiss } = useGuide(
    "invite",
    collab !== null && owner && people !== null && people.length === 1
  );
  const setPeopleOpen = useCollabStore((s) => s.setPeopleOpen);
  if (!show) return null;
  const c = GUIDE_COPY.invite;
  return (
    <div className="flex-shrink-0 px-2 pb-2">
      <GuideCard
        testId="guide-invite"
        title={c.title}
        help={HELP_SLUGS.people}
        onGotIt={dismiss}
        actions={
          <button
            type="button"
            data-testid="guide-invite-add"
            onClick={() => setPeopleOpen(true)}
            className={LINK}
          >
            {c.action}
          </button>
        }
      >
        <p>{c.line}</p>
      </GuideCard>
    </div>
  );
}
