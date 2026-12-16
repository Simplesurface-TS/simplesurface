"use client";

/**
 * Whether the signed-in user is a platform admin, from the same `GET /admin/me` check the admin layout gates on
 * (`{ isAdmin: true }` for an admin; 403 for anyone else). Asked once per signed-in user per page load and shared:
 * every caller reads the one answer. False until it arrives, and on any failure.
 */
import { useEffect, useState } from "react";
import { apiFetch } from "./api";

/** The answer per signed-in user: a sign-out and sign-in as someone else in the same tab asks again. */
const asked = new Map<string, Promise<boolean>>();

/** The signed-in Clerk user's id, read when asked (no hook: the chat also mounts outside a Clerk provider). */
function signedInUserId(): string {
  const clerk = (globalThis as { Clerk?: { user?: { id?: string } | null } }).Clerk;
  return clerk?.user?.id ?? "";
}

export function fetchIsPlatformAdmin(): Promise<boolean> {
  const user = signedInUserId();
  let answer = asked.get(user);
  if (!answer) {
    answer = apiFetch<{ isAdmin?: boolean }>("/admin/me")
      .then((me) => me?.isAdmin === true)
      .catch(() => false);
    asked.set(user, answer);
  }
  return answer;
}

/** Tests only: forget the answers, so the next caller asks again. */
export function resetPlatformAdminForTests(): void {
  asked.clear();
}

export function useIsPlatformAdmin(): boolean {
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    let live = true;
    void fetchIsPlatformAdmin().then((v) => {
      if (live) setIsAdmin(v);
    });
    return () => {
      live = false;
    };
  }, []);
  return isAdmin;
}
