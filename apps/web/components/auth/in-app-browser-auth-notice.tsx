"use client";

import { useEffect, useRef, useState } from "react";
import type { AuthMode } from "@/lib/open-clerk-auth";
import { inAppBrowserName, type InAppBrowser } from "@/lib/in-app-browser";

interface InAppBrowserAuthNoticeProps {
  browser: InAppBrowser;
  mode: AuthMode;
}

function browserInstructions(browser: InAppBrowser): string {
  if (browser === "youtube")
    return "Tap the ••• menu, then choose Open in Safari or Open in browser.";
  return "Open this page in Safari, Chrome, or your phone's default browser.";
}

export function InAppBrowserAuthNotice({ browser, mode }: InAppBrowserAuthNoticeProps) {
  const [copied, setCopied] = useState(false);
  /**
   * The link, shown in a read-only field when the clipboard write
   * fails. Clipboard permission is frequently unavailable in embedded
   * browsers; the fallback used to be `window.prompt`, which is a
   * browser pop-up (house rule: we use our own surfaces). An
   * auto-selected field in the page does the same job — the user
   * long-presses or hits copy on an already-selected string.
   */
  const [manualUrl, setManualUrl] = useState<string | null>(null);
  const manualUrlRef = useRef<HTMLInputElement>(null);
  const action = mode === "signUp" ? "sign up" : "sign in";

  useEffect(() => {
    if (!manualUrl) return;
    requestAnimationFrame(() => {
      manualUrlRef.current?.focus();
      manualUrlRef.current?.select();
    });
  }, [manualUrl]);

  async function copyLink() {
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setManualUrl(null);
    } catch {
      setManualUrl(url);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-paper-white px-5 py-10 text-ink-black">
      <section className="w-full max-w-md rounded-xl border border-paper-parchment bg-white p-6 shadow-[0_12px_32px_rgba(26,26,26,0.08)] sm:p-8">
        <p className="text-sm font-medium text-ink-medium">Open in your browser</p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">
          Google {action} needs a browser
        </h1>
        <p className="mt-4 leading-6 text-ink-medium">
          {inAppBrowserName(browser)} opens this page inside its own browser. Google does not allow
          sign-in there for your security.
        </p>
        <p className="mt-3 leading-6 text-ink-medium">{browserInstructions(browser)}</p>
        <button
          type="button"
          onClick={copyLink}
          className="mt-6 inline-flex min-h-11 items-center rounded-md bg-accent-amber px-4 text-sm font-medium text-on-accent transition-colors hover:bg-accent-amber-light"
        >
          {copied ? "Link copied" : `Copy ${action} link`}
        </button>
        {manualUrl ? (
          <div className="mt-4">
            <label htmlFor="in-app-browser-link" className="block text-sm text-ink-medium">
              Copy this link and open it in your browser.
            </label>
            <input
              id="in-app-browser-link"
              ref={manualUrlRef}
              type="text"
              readOnly
              value={manualUrl}
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.currentTarget.select()}
              data-testid="in-app-browser-manual-link"
              className="mt-1 w-full rounded-md border border-paper-parchment bg-paper-cream px-3 py-2 text-sm text-ink-black"
            />
          </div>
        ) : null}
        <p className="mt-4 text-sm leading-5 text-ink-light">
          Once you open the link in your browser, continue with Google as usual.
        </p>
      </section>
    </main>
  );
}
