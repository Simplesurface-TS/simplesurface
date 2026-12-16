/**
 * The "make my own copy" flow's shared pieces: the share reader's (app/r/[token]/shared-document-client.tsx) and the
 * Library's (components/library/use-library-copy.ts). Moved here unchanged from the share reader, so the Library page
 * does not load the share reader's PDF viewer to reach them.
 */
import { ApiUnreachableError } from "@/lib/api";

/** The only lines a failed copy may show — never the API's raw key (e.g. "active_org_required"). */
export const COPY_FAILED_LINE = "We couldn't copy this into your account. Try again.";
const COPY_UNREACHABLE_LINE = "Couldn't reach Simplesurface. Check your connection and try again.";
const COPY_GONE_LINE = "This link isn't available any more.";

/** Exported for the unit test. A plain sentence for a failed copy, chosen by what failed. */
export function copyErrorLine(err: unknown): string {
  if (err instanceof ApiUnreachableError) return COPY_UNREACHABLE_LINE;
  const status = (err as { status?: number } | null)?.status;
  if (status === 404 || status === 410) return COPY_GONE_LINE;
  return COPY_FAILED_LINE;
}

interface MembershipLike {
  role?: string;
  organization?: { id?: string; publicMetadata?: Record<string, unknown> | null };
}

/** Exported for the unit test. The account's OWN personal org (marked personal, and it is the admin), else null. */
export function ownPersonalOrgId(
  memberships: readonly MembershipLike[] | null | undefined
): string | null {
  const own = (memberships ?? []).find(
    (m) =>
      m.organization?.publicMetadata?.["is_personal"] === true &&
      (m.role === "org:admin" || m.role === "admin")
  );
  return own?.organization?.id ?? null;
}
