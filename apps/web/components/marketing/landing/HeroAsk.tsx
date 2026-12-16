"use client";

/**
 * The hero's question box. Signed out, a question opens the sign-up sheet, which keeps the question in
 * sessionStorage (lib/public-demo-prompt-intent.ts) and sends it once on /dashboard after sign-up. Signed in
 * (rare: middleware sends signed-in visitors on to the app), it starts a workspace with the question.
 * Same behaviour as the ask box of the landing it replaces (v16).
 */

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { useRouter } from "next/navigation";
import { appHref } from "@/components/marketing/app-href";
import { startWorkspaceFromHome } from "@/lib/workspace-actions";
import { writePublicDemoPromptIntent } from "@/lib/public-demo-prompt-intent";
import { SignUpSheet } from "./SignUpSheet";
import { LANDING_PROMPT_MAX_CHARS } from "./landing-copy";
import { HERO } from "./landing-v9-copy";

const APP_HOME = appHref("/dashboard");

export function HeroAsk() {
  const router = useRouter();
  const { isLoaded, isSignedIn } = useAuth();
  const [ask, setAsk] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetQuestion, setSheetQuestion] = useState("");
  const [sending, setSending] = useState(false);
  const [short, setShort] = useState(false);

  // The design's shorter example question on narrow screens. Only the placeholder changes, so nothing moves.
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 520px)");
    const sync = () => setShort(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);

  const begin = useCallback(
    async (raw: string) => {
      const question = raw.trim().slice(0, LANDING_PROMPT_MAX_CHARS);
      if (isLoaded && isSignedIn && question) {
        if (sending) return;
        setSending(true);
        try {
          const result = await startWorkspaceFromHome(question, []);
          router.push(result.href);
        } catch {
          setSending(false);
          writePublicDemoPromptIntent(question, { autoSend: true });
          router.push(APP_HOME);
        }
        return;
      }
      setSheetQuestion(question);
      setSheetOpen(true);
    },
    [isLoaded, isSignedIn, router, sending]
  );

  return (
    <>
      <form
        className="ask"
        data-testid="landing-ask-box"
        onSubmit={(e) => {
          e.preventDefault();
          void begin(ask);
        }}
      >
        <label htmlFor="landing-ask" className="sr-only">
          {HERO.askLabel}
        </label>
        <input
          id="landing-ask"
          name="ask"
          autoComplete="off"
          maxLength={LANDING_PROMPT_MAX_CHARS}
          value={ask}
          onChange={(e) => setAsk(e.target.value)}
          placeholder={short ? HERO.placeholderShort : HERO.placeholder}
        />
        <button
          type="submit"
          aria-label={HERO.askSend}
          disabled={sending}
          data-testid="landing-ask-send"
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
            <path d="M12 19V5M5 12l7-7 7 7" />
          </svg>
        </button>
      </form>
      <SignUpSheet open={sheetOpen} question={sheetQuestion} onClose={() => setSheetOpen(false)} />
    </>
  );
}
