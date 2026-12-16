import { shouldGuardCurrentBrowser } from "./in-app-browser-auth-guard";

export type AuthMode = "signIn" | "signUp";

export interface ClerkAuthModalOptions {
  redirectUrl?: string;
  afterSignInUrl?: string;
  afterSignUpUrl?: string;
  signInUrl?: string;
  signUpUrl?: string;
  /** Prefill fields when Clerk's modal supports them (landing sign-up sheet). */
  initialValues?: { emailAddress?: string };
}

export interface ClerkAuthClient {
  openSignIn?: (options?: ClerkAuthModalOptions) => void | Promise<void>;
  openSignUp?: (options?: ClerkAuthModalOptions) => void | Promise<void>;
}

export interface OpenClerkAuthOptions {
  authBaseUrl?: string;
  clerkOptions?: ClerkAuthModalOptions;
  /** Injection seam for unit tests; production uses location.assign(). */
  navigate?: (url: string) => void;
}

function authRoute(mode: AuthMode, authBaseUrl: string, redirectUrl?: string): string {
  const path = mode === "signUp" ? "/sign-up" : "/sign-in";
  const query = redirectUrl ? `?redirect_url=${encodeURIComponent(redirectUrl)}` : "";
  return `${authBaseUrl.replace(/\/$/, "")}${path}${query}`;
}

/**
 * Opens the existing Clerk modal for supported browsers. In a known embedded
 * browser, it routes through our guarded auth page instead, before the Google
 * button can send the user to accounts.google.com.
 */
export function openClerkAuth(
  clerk: ClerkAuthClient | undefined,
  mode: AuthMode,
  options: OpenClerkAuthOptions = {}
): void {
  const redirectUrl = options.clerkOptions?.redirectUrl ?? "/dashboard";
  const route = authRoute(mode, options.authBaseUrl ?? "", redirectUrl);
  const navigate = options.navigate ?? ((url: string) => window.location.assign(url));

  if (shouldGuardCurrentBrowser()) {
    navigate(route);
    return;
  }

  const openPrimary = mode === "signUp" ? clerk?.openSignUp : clerk?.openSignIn;
  const openFallback = mode === "signUp" ? clerk?.openSignIn : clerk?.openSignUp;

  if (!openPrimary) {
    navigate(route);
    return;
  }

  try {
    void Promise.resolve(openPrimary(options.clerkOptions)).catch(() => {
      try {
        openFallback?.(options.clerkOptions);
      } catch {
        // Keep the existing Clerk fallback behavior: an unavailable optional
        // modal must not throw into the surrounding marketing UI.
      }
    });
  } catch {
    try {
      openFallback?.(options.clerkOptions);
    } catch {
      // See the note above.
    }
  }
}
