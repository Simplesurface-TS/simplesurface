"use client";

/**
 * Joining a workspace by its invite link (API migration 0144), signed in. The public /join/<token> page kept the token
 * for this tab and sent the person here; anyone without an account signed up on the way (Clerk). The page waits until
 * the Terms step is clear (ConsentClearContext), asks to join once, drops the token, and opens the workspace. A link
 * that no longer works, a full workspace or an unverified address shows one plain line and a way home, nothing else.
 * Every line is a copy:collab.LINES entry.
 */

import { useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { ConsentClearContext } from "@/components/shell/consent-gate";
import { dropPendingJoin, joinByLink, pendingJoin } from "@/lib/collab/invite-link";
import { clearRemoved } from "@/lib/collab/membership";
import type { PeopleNotice } from "@/lib/collab/people";
import { fillLine, useCollabLines } from "@/lib/collab/use-collab";
import { useCommandsStore } from "@/lib/commands-store";

export default function JoinByLinkPage() {
  const router = useRouter();
  const lines = useCollabLines(true);
  const consentClear = useContext(ConsentClearContext);
  const [refusal, setRefusal] = useState<PeopleNotice | null>(null);
  // One ask per page load (React's dev double-mount included).
  const asked = useRef(false);

  useEffect(() => {
    if (asked.current || !consentClear) return;
    asked.current = true;
    const held = pendingJoin();
    if (held === null) return setRefusal({ kind: "bad", line: "link_dead" });
    void joinByLink(held).then(async (r) => {
      dropPendingJoin();
      if (!r.ok) return setRefusal(r.notice);
      clearRemoved();
      await useCommandsStore.getState().invalidateWorkspaces();
      router.replace(`/workspace/${encodeURIComponent(r.reply.workspaceId)}`);
    });
  }, [consentClear, router]);

  return (
    <main className="flex flex-1 items-center justify-center px-4 py-16" data-testid="join-by-link">
      {refusal ? (
        <div className="max-w-md text-center">
          <p
            role="alert"
            data-testid="join-by-link-line"
            className="text-[15px] leading-relaxed text-ink-black"
          >
            {fillLine(lines[refusal.line], refusal.vars)}
          </p>
          <Link
            href="/dashboard"
            className="mt-4 inline-block text-[13px] font-semibold text-accent-amber-dark underline-offset-2 hover:underline"
          >
            {lines.link_home}
          </Link>
        </div>
      ) : (
        <p className="flex items-center gap-2 text-[14px] text-ink-medium" role="status">
          <Loader2 size={16} className="animate-spin" aria-hidden />
          {lines.link_joining}
        </p>
      )}
    </main>
  );
}
