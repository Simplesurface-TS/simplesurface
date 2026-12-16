import { SignIn } from "@clerk/nextjs";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { InAppBrowserAuthNotice } from "@/components/auth/in-app-browser-auth-notice";
import { detectInAppBrowser } from "@/lib/in-app-browser";
import { shouldGuardInAppBrowser } from "@/lib/in-app-browser-auth-guard";

/** Not a page for search results: it carries the home page's title and no content of its own. */
export const metadata: Metadata = { robots: { index: false, follow: true } };

/**
 * Sign-in route — Clerk's hosted component. Supports the
 * `/sign-in/factor-one`, `/sign-in/sso-callback/*` sub-routes via
 * the catch-all segment. Clerk's default sign-up link lands on
 * `/sign-up` which we expose separately.
 */
export default async function SignInPage({ params }: { params: Promise<{ rest?: string[] }> }) {
  const { rest } = await params;
  const userAgent = (await headers()).get("user-agent");
  const embeddedBrowser = detectInAppBrowser(userAgent);

  // Guard only the initial entry point. Clerk's factor and callback routes
  // must remain available after a user has moved into a supported browser.
  if (!rest?.length && embeddedBrowser && shouldGuardInAppBrowser(userAgent)) {
    return <InAppBrowserAuthNotice browser={embeddedBrowser} mode="signIn" />;
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-paper-white">
      <SignIn signUpUrl="/sign-up" />
    </div>
  );
}
