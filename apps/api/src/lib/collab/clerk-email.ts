/**
 * K3: the one email an invite may be claimed with, the person's Clerk VERIFIED PRIMARY address. A secondary address,
 * or a primary Clerk has not verified, claims nothing (an address anyone can type into a profile must not open
 * someone else's workspace).
 *
 * Two sources, one rule: Clerk's backend API (the claim on a workspace-list load) and the signed user.created
 * webhook payload (snake_case JSON).
 */
import { createClerkClient } from "@clerk/backend";
import { normalizeEmail } from "@simplesurface/shared";

interface ClerkAddress {
  id: string;
  email: string;
  verified: boolean;
}

/** The verified primary address, lower-cased, or null. */
export function verifiedPrimaryOf(
  addresses: readonly ClerkAddress[],
  primaryId: string | null | undefined
): string | null {
  if (!primaryId) return null;
  const primary = addresses.find((a) => a.id === primaryId);
  return primary?.verified ? normalizeEmail(primary.email) : null;
}

/** The user.created / user.updated webhook payload's addresses. */
export function verifiedPrimaryFromWebhook(data: {
  email_addresses?: Array<{
    id: string;
    email_address: string;
    verification?: { status?: string | null } | null;
  }> | null;
  primary_email_address_id?: string | null;
}): string | null {
  return verifiedPrimaryOf(
    (data.email_addresses ?? []).map((e) => ({
      id: e.id,
      email: e.email_address,
      verified: e.verification?.status === "verified",
    })),
    data.primary_email_address_id
  );
}

/**
 * Ask Clerk for the person's verified primary address. Null without a secret key (local test auth has no Clerk) or
 * when Clerk cannot be reached: the claim simply waits for the next load.
 */
export async function fetchVerifiedPrimaryEmail(clerkUserId: string): Promise<string | null> {
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) return null;
  const user = await createClerkClient({ secretKey }).users.getUser(clerkUserId);
  return verifiedPrimaryOf(
    user.emailAddresses.map((e) => ({
      id: e.id,
      email: e.emailAddress,
      verified: e.verification?.status === "verified",
    })),
    user.primaryEmailAddressId
  );
}
