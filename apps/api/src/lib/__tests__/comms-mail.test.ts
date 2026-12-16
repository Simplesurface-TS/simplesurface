// Comms mail: the batch sender's pacing and limits (fetch stubbed, nothing leaves the machine), and the words of the
// two emails.
import { afterEach, describe, expect, it, vi } from "vitest";
import { sendMailBatch } from "../mail.js";
import { answerTextOf, feedbackReplyEmail, noticeEmail } from "../comms.js";

const msg = (i: number) => ({ to: `p${i}@x.test`, subject: "s", text: "t", html: "<p>t</p>" });

describe("sendMailBatch", () => {
  afterEach(() => {
    delete process.env.MAIL_API_KEY;
    vi.unstubAllGlobals();
  });

  it("sends nothing without the mail key", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await sendMailBatch([msg(1), msg(2)])).toEqual({ sent: 0, failed: 2, noKey: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("one message per person, 100 to a call, a pause between calls", async () => {
    process.env.MAIL_API_KEY = "k";
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const pause = vi.fn(async () => undefined);
    const out = await sendMailBatch(
      Array.from({ length: 250 }, (_, i) => msg(i)),
      pause
    );
    expect(out).toEqual({ sent: 250, failed: 0, noKey: false });
    const sizes = fetchMock.mock.calls.map(
      (c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string).length
    );
    expect(sizes).toEqual([100, 100, 50]);
    const first = JSON.parse(
      (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string
    )[0];
    expect(first.to).toEqual(["p0@x.test"]);
    expect(pause).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledWith(500);
  });

  it("waits the server's retry-after once on 429, and counts a refused batch as failed", async () => {
    process.env.MAIL_API_KEY = "k";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "2" } }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockResolvedValueOnce(new Response("", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const pause = vi.fn(async () => undefined);
    const out = await sendMailBatch(
      Array.from({ length: 101 }, (_, i) => msg(i)),
      pause
    );
    expect(out).toEqual({ sent: 100, failed: 1, noKey: false });
    expect(pause).toHaveBeenCalledWith(2000);
  });
});

describe("comms copy", () => {
  it("the reply email quotes what they wrote and carries the reply", () => {
    const m = feedbackReplyEmail({ name: "Ana Rao", feedback: " It broke ", reply: "Fixed." });
    expect(m.subject).toBe("We replied to your feedback");
    expect(m.text).toMatch(
      /^Hi Ana,\n\nThanks for telling us\. You wrote:\n\n“It broke”\n\nOur reply:\n\nFixed\./
    );
    expect(m.text).toContain("open the bell at the top of the app");
  });

  it("the notice email", () => {
    const m = noticeEmail({ name: null, title: "Moe is down", body: "" });
    expect(m.subject).toBe("Simplesurface: Moe is down");
    expect(m.text).toMatch(
      /^Hi,\n\nMoe is down\n\nYou will also see this in the app while it lasts\./
    );
  });

  it("an answer's words are its text segments", () => {
    expect(
      answerTextOf([
        { type: "text", text: "a" },
        { type: "cite", id: "x" },
        { type: "text", text: "b" },
      ])
    ).toBe("ab");
    expect(answerTextOf(null)).toBe("");
    expect(answerTextOf([{ type: "text", text: "abcdef" }], 4)).toBe("abc…");
  });
});
