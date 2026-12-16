/**
 * Self-serve account deletion client (#23). Deletes the caller's own
 * Clerk identity server-side; the `user.deleted` webhook then runs the
 * same `eraseUser` engine as admin/cron erasure. See
 * apps/api/src/routes/user-account/index.ts.
 */

import { apiFetch } from "./api";

export function deleteOwnAccount(): Promise<{ ok: true }> {
  return apiFetch<{ ok: true }>("/user/account/delete", {
    method: "POST",
    body: JSON.stringify({ confirm: "DELETE" }),
  });
}
