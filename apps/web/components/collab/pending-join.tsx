"use client";

/**
 * A workspace invite link opened before signing in (API migration 0144): the token is held for this tab
 * (lib/collab/invite-link.ts). If sign-up lands the person somewhere other than /join (a forced after-sign-up URL in
 * Clerk, onboarding), this sends them on to /join once they are in the app, so the link is never dropped silently.
 * Renders nothing.
 */

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { pendingJoin } from "@/lib/collab/invite-link";

export function PendingJoinResume() {
  const pathname = usePathname();
  const router = useRouter();
  useEffect(() => {
    if (pathname !== "/join" && pendingJoin()) router.replace("/join");
  }, [pathname, router]);
  return null;
}
