/**
 * "See as this user": open a read-only, 15-minute impersonation session (POST /admin/impersonate/:userId/start), keep
 * its token, and hard-navigate to /dashboard so the analyst shell remounts with the impersonation banner on top.
 * Shared by the users list and the person page. Resolves to the error to show, or never resolves (the page navigates).
 */

import { apiFetch, setImpersonateToken } from "@/lib/api";

interface ImpersonateStartResponse {
  session: { token: string };
}

export async function startImpersonation(userId: string): Promise<string> {
  try {
    const res = await apiFetch<ImpersonateStartResponse>(`/admin/impersonate/${userId}/start`, {
      method: "POST",
    });
    setImpersonateToken(res.session.token);
    window.location.href = "/dashboard";
    return await new Promise<string>(() => {});
  } catch (err) {
    const message = (err as Error).message ?? "";
    if (message === "impersonation_already_active")
      return "You are already seeing the app as someone. Stop that first (the bar at the top of the app).";
    if (message === "cannot_impersonate_self") return "That's you.";
    return "Couldn't open the app as this person. Try again.";
  }
}
