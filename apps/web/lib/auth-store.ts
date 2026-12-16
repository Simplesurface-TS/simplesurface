"use client";

/**
 * Sprint 7 — compatibility shim.
 * Hardened in Sprint 9.1.
 *
 * The old Zustand + localStorage email/password store is gone.
 * `useAuthStore` now reads identity live from Clerk so the existing
 * consumers (sidebar, dashboard, workspace shell, etc.) keep
 * compiling without per-file rewrites. The shape they destructure
 * (`token`, `user`, `logout`) stays — but `token` is always `null`
 * because the API client (`lib/api.ts`) now fetches Clerk session
 * tokens internally per request.
 *
 * Sprint 9.1 regression context: between Sprint 7 and Sprint 9.1,
 * callers that did `if (!token) return` would silently short-circuit
 * — `token` is always `null`, so every guarded code path no-op'd.
 * The shim now defends against a recurrence: in development/test,
 * reading `.token` throws with a migration message. In production
 * the read still returns `null` so a stray consumer degrades
 * gracefully (broken feature, not a crashed page). Dev surfaces the
 * misuse loudly so it can't slip into a deploy unnoticed.
 *
 * Consumers reading `user.id` / `user.email` / `user.name` see values
 * resolved from Clerk's `useUser()`. `logout()` calls Clerk's
 * `signOut()`.
 *
 * A future sprint should finish the migration — replace
 * `useAuthStore(...)` callsites with direct Clerk hooks
 * (`useAuth()`, `useUser()`, `useClerk()`) and delete this shim.
 */

import { useClerk, useUser } from "@clerk/nextjs";

export interface AuthShimUser {
  id: string;
  email: string;
  name: string;
}

export interface AuthShimState {
  /**
   * @deprecated Sprint 7 — always `null`. Reading this field throws
   * in development/test (see shim hardening below). `apiFetch` /
   * `apiUploadFile` / `apiDownloadFile` / `runMoe` all resolve the
   * Clerk session token internally; callers don't need to thread
   * it any more. Remove `if (!token) return` guards and stop
   * passing `token` explicitly.
   */
  token: null;
  user: AuthShimUser | null;
  logout: () => void;
}

/**
 * Build the state object. The `token` field is a getter that throws
 * in development/test and returns `null` in production. We attach it
 * via `Object.defineProperty` so the trap fires when the selector
 * reads `s.token`, not earlier.
 */
function makeShimState(user: AuthShimUser | null, logout: () => void): AuthShimState {
  const state = { user, logout } as AuthShimState;
  Object.defineProperty(state, "token", {
    enumerable: true,
    configurable: false,
    get(): null {
      if (process.env.NODE_ENV !== "production") {
        throw new Error(
          "[auth-shim] Reading `token` from useAuthStore is a Sprint 7 regression. " +
            "apiFetch / apiUploadFile / apiDownloadFile / runMoe resolve Clerk tokens " +
            "internally — remove the `if (!token) return` guard and stop passing " +
            "`token` explicitly. This getter returns null in production but throws " +
            "in development/test to prevent the same silent no-op from slipping " +
            "into a deploy. If a legitimate need for the live token exists, read " +
            "`window.Clerk.session.getToken()` directly."
        );
      }
      return null;
    },
  });
  return state;
}

/**
 * Selector hook. Mirrors the old Zustand signature
 * (`useAuthStore(selector?)`), lets existing calls like
 * `useAuthStore((s) => s.user)` keep working.
 */
export function useAuthStore(): AuthShimState;
export function useAuthStore<T>(selector: (s: AuthShimState) => T): T;
export function useAuthStore<T>(selector?: (s: AuthShimState) => T): T | AuthShimState {
  const { user } = useUser();
  const { signOut } = useClerk();

  const shimUser: AuthShimUser | null = user
    ? {
        id: user.id,
        email: user.primaryEmailAddress?.emailAddress ?? "",
        name: user.fullName ?? user.username ?? user.primaryEmailAddress?.emailAddress ?? "",
      }
    : null;
  const logout = () => {
    void signOut();
  };

  const state = makeShimState(shimUser, logout);
  return selector ? selector(state) : state;
}

/**
 * Module-level accessor for non-React code paths (Zustand stores
 * that call `useAuthStore.getState()`). Returns a stale-ish snapshot:
 * `token` still uses the hardened getter (null in prod, throws in
 * dev/test); `user` is whatever Clerk has cached on `window.Clerk.user`.
 *
 * Attached as a static method on the hook to match the old
 * `useAuthStore.getState()` signature Zustand exposes.
 */
useAuthStore.getState = function getState(): AuthShimState {
  if (typeof window === "undefined") {
    return makeShimState(null, () => {});
  }
  const clerk = (
    window as unknown as {
      Clerk?: {
        user?: {
          id: string;
          primaryEmailAddress?: { emailAddress?: string };
          fullName?: string | null;
        };
        signOut?: () => Promise<void>;
      };
    }
  ).Clerk;
  const u = clerk?.user;
  const shimUser: AuthShimUser | null = u
    ? {
        id: u.id,
        email: u.primaryEmailAddress?.emailAddress ?? "",
        name: u.fullName ?? u.primaryEmailAddress?.emailAddress ?? "",
      }
    : null;
  return makeShimState(shimUser, () => {
    void clerk?.signOut?.();
  });
};
