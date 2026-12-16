import { SignUp } from "@clerk/nextjs";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { InAppBrowserAuthNotice } from "@/components/auth/in-app-browser-auth-notice";
import { detectInAppBrowser } from "@/lib/in-app-browser";
import { shouldGuardInAppBrowser } from "@/lib/in-app-browser-auth-guard";

/** Not a page for search results: it carries the home page's title and no content of its own. */
export const metadata: Metadata = { robots: { index: false, follow: true } };

/**
 * Sign-up route — Clerk's hosted component. Post-signup Clerk
 * redirects to the configured afterSignUpUrl (set in Clerk dashboard,
 * we use `/dashboard`).
 */
export default async function SignUpPage({ params }: { params: Promise<{ rest?: string[] }> }) {
  const { rest } = await params;
  const userAgent = (await headers()).get("user-agent");
  const embeddedBrowser = detectInAppBrowser(userAgent);

  if (!rest?.length && embeddedBrowser && shouldGuardInAppBrowser(userAgent)) {
    return <InAppBrowserAuthNotice browser={embeddedBrowser} mode="signUp" />;
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-paper-white">
      <SignUp signInUrl="/sign-in" />
    </div>
  );
}
