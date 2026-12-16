"use client";

/**
 * The address a workspace invite link carries (/join/<token>, API migration 0144). Public: it only keeps the token for
 * this tab (lib/collab/invite-link.ts holdPendingJoin) and moves on to /join, which is behind sign-in like every app
 * page. So someone new signs up through the usual Clerk flow and comes back to /join with no token in any redirect
 * URL, and the address bar and history keep only /join. The token still reaches the web service's access log once,
 * as this page's own request: turning the link off is the remedy for a link that went where it shouldn't.
 */

import { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { COLLAB_LINES_DEFAULT } from "@simplesurface/shared";
import { holdPendingJoin } from "@/lib/collab/invite-link";

export default function InviteLinkLanding() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();

  useEffect(() => {
    if (token) holdPendingJoin(token);
    router.replace("/join");
  }, [token, router]);

  return (
    <main
      className="flex min-h-screen items-center justify-center bg-paper-white px-4 text-[14px] text-ink-medium"
      role="status"
      data-testid="join-landing"
    >
      {COLLAB_LINES_DEFAULT.link_joining}
    </main>
  );
}
