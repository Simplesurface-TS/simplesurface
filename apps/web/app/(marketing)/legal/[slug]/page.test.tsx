// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import LegalPage, { generateStaticParams } from "./page";
import { PRIVACY, TERMS } from "@/lib/legal";

afterEach(() => cleanup());

async function renderSlug(slug: string) {
  render(await LegalPage({ params: Promise.resolve({ slug }) }));
  return document.body.textContent ?? "";
}

describe("/legal pages (launch blocker 3)", () => {
  it("serves exactly terms and privacy", () => {
    expect(generateStaticParams()).toEqual([{ slug: "terms" }, { slug: "privacy" }]);
  });

  it("renders the Terms from its source file, no longer marked as a draft", async () => {
    const text = await renderSlug("terms");
    expect(screen.getByRole("heading", { name: TERMS.title })).toBeTruthy();
    expect(text).not.toMatch(/working draft|pending (legal )?review|placeholder/i);
    expect(text).toMatch(/You pay as you go, in US dollars/);
    // Refunds (CEO, 22 Oct): none, except where the law requires one; a request may be looked at case by case.
    expect(text).toMatch(
      /Payments are not refundable, including when you close your account, except where the law requires a refund\./
    );
    expect(text).toMatch(/We may look at a refund request case by case;/);
    // LEG1 (28 Oct decision): an agreed refund goes back through Razorpay.
    expect(text).toContain("a refund we agree to is paid back through Razorpay.");
    expect(text).not.toMatch(/free trial|subscription plans|credit top-up/i);
  });

  it("the Privacy Policy names every company we send data to", async () => {
    const text = await renderSlug("privacy");
    expect(screen.getByRole("heading", { name: PRIVACY.title })).toBeTruthy();
    for (const name of [
      "Anthropic",
      "OpenAI",
      "OpenRouter",
      "Fireworks AI",
      "Together AI",
      "Groq",
      "Exa",
      "World Bank",
      "Federal Reserve Bank of St. Louis",
      "Langfuse",
      "Clerk",
      "Razorpay",
      "Google Cloud",
      "Upstash",
    ]) {
      expect(text).toContain(name);
    }
    expect(text).not.toMatch(/analytics cookies/i);
    // Clerk holds passwords (CEO, 22 Oct): we never say we keep a password hash.
    expect(text).not.toMatch(/password hash/i);
  });

  it("names the operator, its address and the Grievance Officer; no subscription to cancel (CEO, 22 Oct)", async () => {
    const terms = await renderSlug("terms");
    expect(terms).toContain("Simplesurface Technology Solutions Private Limited");
    expect(terms).toContain("Indiranagar, Bangalore North, Bengaluru, Karnataka 560038, India");
    expect(terms).toContain("courts of Bengaluru, India");
    expect(terms).toContain("joshua@simplesurface.ai");
    expect(terms).toMatch(/close your account at any time/);
    expect(terms).not.toMatch(/cancel/i);
    expect(terms).toContain("Last updated 30 October 2026");
    expect(terms).toContain("Effective 30 October 2026.");
    cleanup();
    const privacy = await renderSlug("privacy");
    expect(privacy).toContain("Joshua Soans, joshua@simplesurface.ai");
    expect(privacy).toContain(
      "We acknowledge within 3 working days and aim to resolve within 30 days."
    );
    expect(privacy).not.toMatch(/\[(Registered|Grievance|privacy@|grievance@|legal@|3\]|30\])/);
    expect(privacy).toContain("Effective 30 October 2026.");
  });

  it("covers what we now keep and who can read it (LEG1, 30 Oct)", async () => {
    const privacy = await renderSlug("privacy");
    // The turn record: 90 days, no file copies; staff reads are recorded; a test copy is kept.
    expect(privacy).toContain("for up to 90 days");
    expect(privacy).toContain("It does not hold copies of your files.");
    expect(privacy).toContain("Each time they open one, we record who did and when.");
    expect(privacy).toContain(
      "If we turn a record into a test, we keep that copy until we delete it."
    );
    // Shared workspaces: what members see, what stays private, versions, the Team thread.
    expect(privacy).toContain("Your chats and your own canvas stay private to you.");
    expect(privacy).toContain("Those copies are deleted with the file.");
    expect(privacy).toContain("Lines in a workspace's Team thread cannot be edited or deleted");
    // Third parties as the code names them: OpenAI draws pictures, Resend sends invitations, feedback replies and notices.
    expect(privacy).toContain("OpenAI draws the pictures Simplesurface makes for you");
    expect(privacy).toContain(
      "Resend sends our emails: invitations to a workspace, our replies to your feedback, and serious service notices."
    );
    expect(privacy).toContain("Resend (our emails)");
    expect(privacy).toContain("If you send us feedback from inside the app");
    cleanup();
    const terms = await renderSlug("terms");
    // The payer rule (K6).
    expect(terms).toContain(
      "the owner decides for each person who can edit whether their use is charged to the workspace's balance or to their own."
    );
    expect(terms).toContain("they see what is shared in it");
  });

  it("never uses the banned words (copy rules, 28 Oct)", () => {
    for (const doc of [TERMS, PRIVACY]) {
      const text = [doc.standfirst, doc.summary, ...doc.sections.flatMap((s) => s.paragraphs)].join(
        " "
      );
      expect(text).not.toMatch(
        /\bverified\b|hallucination|defensible|AI-powered|\bcredits?\b|\breports?\b|\breviewers?\b|\bdrafts?\b/i
      );
    }
  });

  it("Privacy retention states the decided periods (CEO, 22 Oct)", async () => {
    const text = await renderSlug("privacy");
    expect(text).toContain("it stays in the Bin for 30 days and is then deleted for good");
    expect(text).toContain("up to 30 more days");
    expect(text).toContain("in India, up to 8 years");
    expect(text).toContain(
      "Our request and error logs on Google Cloud are kept for up to 30 days."
    );
    expect(text).not.toMatch(/up to 7 days/);
  });

  it("Privacy sections 7 and 8 match the third-party audit (CEO, 22 Oct)", async () => {
    const text = await renderSlug("privacy");
    expect(text).toContain("Zero data retention is on for our Together AI and Groq accounts");
    expect(text).toContain(
      "It never receives your documents. Exa's policy allows it to use search queries"
    );
    expect(text).toContain("Simplesurface's streamed answer text for up to an hour");
    expect(text).toContain("live document edits");
    // Bring-your-own-keys is hidden, so neither document speaks of model keys.
    expect(text).not.toMatch(/model key|your key|bring-your-own/i);
    expect(text).toContain("never the content of your documents or Simplesurface's answers");
    expect(text).toContain("Database backups are held in Google Cloud's Asia region.");
    expect(text).toContain("Fireworks AI, OpenRouter and Groq process data in the United States");
    expect(text).toContain("may process data in the US or other countries where they operate");
    // Dormant: no caller in the app, so not listed. Langfuse no longer said to receive prompt text.
    expect(text).not.toMatch(/Document AI/);
    expect(text).not.toMatch(/prompt and response text/);
  });

  it("no placeholder or counsel marker is left in either document", () => {
    for (const doc of [TERMS, PRIVACY]) {
      const strings = [
        doc.title,
        doc.standfirst,
        doc.summary,
        doc.lastUpdated,
        ...doc.sections.flatMap((s) => [s.heading, ...s.paragraphs]),
      ];
      for (const s of strings) {
        expect(s).not.toMatch(/\[(N|date)\]|\[[^\]]*counsel|counsel[^\]]*\]|TODO/i);
        expect(s).not.toMatch(/\[[^\]]*\]/);
      }
    }
  });

  it("the API seed copy mirrors the source word for word", () => {
    // A plain path: jsdom's URL is not accepted by node's fileURLToPath.
    const here = dirname(fileURLToPath(import.meta.url));
    const seed = readFileSync(
      resolve(here, "../../../../../api/src/db/seed-marketing-content.ts"),
      "utf8"
    );
    for (const doc of [TERMS, PRIVACY]) {
      expect(seed).toContain(JSON.stringify(doc.standfirst));
      for (const section of doc.sections) {
        expect(seed).toContain(`<h2>${section.heading}</h2>`);
        for (const p of section.paragraphs) expect(seed).toContain(`<p>${p}</p>`);
      }
    }
  });

  it("any other slug is a 404", async () => {
    await expect(LegalPage({ params: Promise.resolve({ slug: "cookies" }) })).rejects.toThrow();
  });
});
