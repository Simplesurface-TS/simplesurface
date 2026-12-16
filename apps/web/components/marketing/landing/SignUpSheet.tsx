"use client";

/**
 * Landing sign-up sheet (brief addendum 1): question kept in sessionStorage;
 * Clerk redirect goes to /dashboard without putting the question in a third-party query string.
 */

import { useEffect, useId, useRef, useState } from "react";
import { useClerk } from "@clerk/nextjs";
import { openClerkAuth } from "@/lib/open-clerk-auth";
import { writePublicDemoPromptIntent } from "@/lib/public-demo-prompt-intent";
import { LANDING_PROMPT_MAX_CHARS, LANDING_SIGNUP_SHEET } from "./landing-copy";

const RETURN_PATH = "/dashboard";

export function SignUpSheet({
  open,
  question,
  onClose,
}: {
  open: boolean;
  question: string;
  onClose: () => void;
}) {
  const clerk = useClerk();
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [email, setEmail] = useState("");
  const trimmed = question.trim().slice(0, LANDING_PROMPT_MAX_CHARS);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const stageAndSignUp = (opts?: { emailAddress?: string }) => {
    writePublicDemoPromptIntent(trimmed, { autoSend: true });
    const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");
    openClerkAuth(clerk, "signUp", {
      authBaseUrl: APP_URL,
      clerkOptions: {
        redirectUrl: RETURN_PATH,
        afterSignUpUrl: RETURN_PATH,
        afterSignInUrl: RETURN_PATH,
        ...(opts?.emailAddress ? { initialValues: { emailAddress: opts.emailAddress } } : {}),
      },
    });
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-overlay-bg p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="landing-signup-sheet"
        className="flex max-h-[min(640px,90vh)] w-full max-w-[840px] flex-col overflow-hidden rounded-lg border border-paper-parchment bg-paper-white shadow-elevation-2 md:flex-row"
      >
        <div className="hidden min-h-0 flex-1 flex-col gap-3 border-r border-paper-parchment bg-paper-cream p-5 md:flex">
          <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-ink-medium">
            Your workspace
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-paper-parchment bg-paper-white">
            <div className="border-b border-paper-parchment px-3 py-2 font-display text-[13px] font-semibold text-ink-black">
              {LANDING_SIGNUP_SHEET.paneHeader}
            </div>
            <div className="flex flex-1 flex-col gap-2 p-3">
              <div className="max-w-[92%] self-end rounded-md bg-paper-sand px-2.5 py-2 text-[12px] leading-snug text-ink-black">
                {trimmed || "…"}
              </div>
              <div className="text-[11px] text-ink-medium">{LANDING_SIGNUP_SHEET.paneHint}</div>
            </div>
          </div>
        </div>
        <div className="flex w-full flex-col gap-4 p-5 md:w-[46%] md:max-w-[380px]">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2
                id={titleId}
                className="m-0 font-display text-[20px] font-semibold text-ink-black"
              >
                {LANDING_SIGNUP_SHEET.saved}
              </h2>
              <p className="mt-2 m-0 text-[15px] leading-snug text-ink-dark">
                {LANDING_SIGNUP_SHEET.body}
              </p>
            </div>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label={LANDING_SIGNUP_SHEET.closeLabel}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-medium hover:bg-paper-sand hover:text-ink-black"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
          <button
            type="button"
            data-testid="landing-signup-google"
            onClick={() => stageAndSignUp()}
            className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-paper-parchment bg-paper-cream px-3 text-[14px] font-medium text-ink-black hover:bg-paper-sand"
          >
            {LANDING_SIGNUP_SHEET.google}
          </button>
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              stageAndSignUp({ emailAddress: email.trim() || undefined });
            }}
          >
            <label
              className="text-[12px] font-medium text-ink-medium"
              htmlFor="landing-signup-email"
            >
              {LANDING_SIGNUP_SHEET.emailLabel}
            </label>
            <input
              id="landing-signup-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={LANDING_SIGNUP_SHEET.emailPlaceholder}
              className="min-h-11 rounded-md border border-paper-parchment bg-paper-white px-3 text-[14px] text-ink-black outline-none focus:border-accent-amber"
            />
            <button
              type="submit"
              data-testid="landing-signup-email-continue"
              className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-accent-amber px-3 text-[14px] font-semibold text-on-accent hover:bg-accent-amber-light"
            >
              {LANDING_SIGNUP_SHEET.emailContinue}
            </button>
          </form>
          <p className="m-0 text-[12px] text-ink-medium">{LANDING_SIGNUP_SHEET.footing}</p>
        </div>
      </div>
    </div>
  );
}
