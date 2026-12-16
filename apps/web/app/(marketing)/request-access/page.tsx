"use client";

/**
 * /request-access — soft beta-gate email capture for the marketing
 * apex (simplesurface.ai). During limited beta the apex routes "Request
 * access" CTAs here (the app subdomain keeps /sign-up open). This page
 * lives in the `(marketing)` route group, so it renders inside the
 * shared `.landing-paper` chrome (nav + footer) from layout.tsx and is
 * already public in Clerk middleware.
 *
 * Voice: humanized, contractions, NO em dashes.
 */

import { useState, type FormEvent } from "react";
import { PageHeader } from "@/components/marketing/site-chrome";
import { Button } from "@/components/marketing/landing/Button";
import { API_URL } from "@/lib/api";

type Status = "idle" | "submitting" | "done" | "error";

export default function RequestAccessPage() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<Status>("idle");

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === "submitting") return;

    const trimmedEmail = email.trim();
    // Light client-side guard; the API re-validates.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setStatus("error");
      return;
    }

    setStatus("submitting");
    try {
      const res = await fetch(`${API_URL}/landing/request-access`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: trimmedEmail,
          name: name.trim() || undefined,
          source: "landing",
        }),
      });
      if (!res.ok) throw new Error(`request failed: ${res.status}`);
      setStatus("done");
    } catch {
      setStatus("error");
    }
  }

  return (
    <div className="px-8 pt-[120px] pb-24">
      <div className="max-w-[600px] mx-auto">
        <PageHeader
          kicker="Limited beta"
          title="Request access"
          standfirst="We're opening Simplesurface to a small group at a time so we can look after everyone properly. Leave your email and we'll be in touch when there's a spot for you."
        />

        {status === "done" ? (
          <div className="rounded-lg border border-paper-parchment bg-paper-cream/60 px-6 py-7">
            <p className="font-display text-[20px] leading-[1.4] tracking-[-0.005em] text-ink-black">
              You&apos;re on the list. We&apos;ll be in touch.
            </p>
            <p className="mt-2 font-display text-[15px] leading-[1.55] text-ink-medium">
              Thanks for your interest. Keep an eye on your inbox.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-5" noValidate>
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="ra-name"
                className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-ink-light"
              >
                Name <span className="text-ink-light/70">(optional)</span>
              </label>
              <input
                id="ra-name"
                type="text"
                value={name}
                maxLength={200}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                className="h-11 rounded-md border border-paper-parchment bg-paper-white px-3.5 text-[15px] text-ink-black outline-none transition-colors focus:border-accent-amber"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="ra-email"
                className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-ink-light"
              >
                Email
              </label>
              <input
                id="ra-email"
                type="email"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (status === "error") setStatus("idle");
                }}
                autoComplete="email"
                placeholder="you@company.com"
                className="h-11 rounded-md border border-paper-parchment bg-paper-white px-3.5 text-[15px] text-ink-black outline-none transition-colors focus:border-accent-amber"
              />
            </div>

            {status === "error" ? (
              <p className="font-display text-[14px] text-accent-salmon">
                Something didn&apos;t go through. Please check your email address and try again.
              </p>
            ) : null}

            <div className="mt-1">
              <button
                type="submit"
                disabled={status === "submitting"}
                className="disabled:opacity-60"
              >
                <Button variant="primary" size="lg">
                  {status === "submitting" ? "Sending..." : "Request access"}
                  {status === "submitting" ? null : <>&nbsp;&rarr;</>}
                </Button>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
