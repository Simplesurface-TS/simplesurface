/**
 * Studio-unlock feature flags (Sprint 4 / item A).
 *
 * Two independent env reads, both default OFF so the whole feature
 * ships dark:
 *
 *   STUDIO_UNLOCK_ENFORCED — server-side. When unset/not "1", every
 *     entitlement check in `entitlement.ts` passes unconditionally
 *     (current behavior: nobody is locked out). The request/approve/
 *     pay plumbing itself is always live regardless of this flag, so
 *     it can be exercised end-to-end in staging before the owner
 *     flips enforcement on.
 *
 *   NEXT_PUBLIC_STUDIO_UNLOCK_ENFORCED — client-side (apps/web). When
 *     unset/not "1", MoePanelStudioTab renders Studio normally; when
 *     "1", an unentitled user sees the lock gate instead.
 *
 * Read at call time (not module load) so tests can flip the env
 * mid-run without re-importing.
 */
export function isStudioUnlockEnforced(): boolean {
  return process.env.STUDIO_UNLOCK_ENFORCED === "1";
}
