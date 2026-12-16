/**
 * K3: sendMail fails soft. No key, a refusal or a network error answers `{ sent: false }` and never throws; with the
 * key, one POST to Resend's HTTP API from the fixed address.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAIL_FROM, sendMail, textToHtml } from "../mail.js";

const msg = { to: "a@b.co", subject: "Hi", text: "Hello", html: "<p>Hello</p>" };

afterEach(() => {
  delete process.env.MAIL_API_KEY;
  vi.unstubAllGlobals();
});

describe("sendMail", () => {
  it("without MAIL_API_KEY: not sent, nothing called", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await sendMail(msg)).toEqual({ sent: false, reason: "no_key" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("with the key: one POST to Resend, from invites@simplesurface.ai", async () => {
    process.env.MAIL_API_KEY = "test-key";
    const fetch = vi.fn(async () => new Response(JSON.stringify({ id: "m1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    expect(await sendMail(msg)).toEqual({ sent: true, id: "m1" });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-key");
    expect(JSON.parse(init.body as string)).toEqual({
      from: MAIL_FROM,
      to: ["a@b.co"],
      subject: "Hi",
      text: "Hello",
      html: "<p>Hello</p>",
    });
    expect(MAIL_FROM).toContain("invites@simplesurface.ai");
  });

  it("a refusal or a network error: not sent, no throw", async () => {
    process.env.MAIL_API_KEY = "test-key";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 422 }))
    );
    expect(await sendMail(msg)).toEqual({ sent: false, reason: "refused", status: 422 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("offline");
      })
    );
    expect(await sendMail(msg)).toEqual({ sent: false, reason: "failed" });
  });
});

describe("textToHtml", () => {
  it("escapes, and makes links clickable", () => {
    expect(textToHtml("<b> & https://app.simplesurface.ai now")).toBe(
      '<p>&lt;b&gt; &amp; <a href="https://app.simplesurface.ai">https://app.simplesurface.ai</a> now</p>'
    );
  });
});
