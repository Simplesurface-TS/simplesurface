/**
 * Transactional mail (K3): `sendMail` for one message and `sendMailBatch` for many, over HTTPS with `fetch`. No mail
 * library.
 *
 * One driver, Resend's HTTP API (POST https://api.resend.com/emails), used when `MAIL_API_KEY` is set. Without the
 * key, or when the send fails, `sendMail` answers `{ sent: false }` and never throws: the caller (the invite) has
 * already done its real work, and the owner is told to pass the invite on.
 *
 * The from-address is a constant: sending as simplesurface.ai needs the domain's SPF and DKIM records at the
 * provider, which the lead sets up with the key.
 */

export const MAIL_FROM = "Simplesurface <invites@simplesurface.ai>";

const RESEND_URL = "https://api.resend.com/emails";
const SEND_TIMEOUT_MS = 10_000;

/** Resend's batch call takes up to 100 messages; its rate limit is 10 calls a second per team (shared by every key). */
const BATCH_SIZE = 100;
/** Two calls a second at most: well inside the limit, leaving room for the invites and replies sent meanwhile. */
const BATCH_GAP_MS = 500;

interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

type MailResult =
  | { sent: true; id: string | null }
  | { sent: false; reason: "no_key" | "refused" | "failed"; status?: number };

export async function sendMail(msg: MailMessage): Promise<MailResult> {
  const key = process.env.MAIL_API_KEY;
  if (!key) return { sent: false, reason: "no_key" };
  try {
    const res = await fetch(RESEND_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: MAIL_FROM,
        to: [msg.to],
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!res.ok) return { sent: false, reason: "refused", status: res.status };
    const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
    return { sent: true, id: typeof body?.id === "string" ? body.id : null };
  } catch {
    return { sent: false, reason: "failed" };
  }
}

/**
 * Many messages, one per recipient (never one message to many addresses), over Resend's batch call: 100 a call, two
 * calls a second. A refusal for rate (429) waits the server's retry-after once and tries that batch again. Never
 * throws; answers how many were accepted and how many were not.
 */
export async function sendMailBatch(
  msgs: readonly MailMessage[],
  pause: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<{ sent: number; failed: number; noKey: boolean }> {
  const key = process.env.MAIL_API_KEY;
  if (!key) return { sent: 0, failed: msgs.length, noKey: true };
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < msgs.length; i += BATCH_SIZE) {
    if (i > 0) await pause(BATCH_GAP_MS);
    const chunk = msgs.slice(i, i + BATCH_SIZE);
    const body = JSON.stringify(
      chunk.map((m) => ({
        from: MAIL_FROM,
        to: [m.to],
        subject: m.subject,
        text: m.text,
        html: m.html,
      }))
    );
    const post = () =>
      fetch(`${RESEND_URL}/batch`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    try {
      let res = await post();
      if (res.status === 429) {
        const wait = Number(res.headers.get("retry-after"));
        await pause(Number.isFinite(wait) && wait > 0 ? Math.min(wait, 60) * 1000 : 1000);
        res = await post();
      }
      if (res.ok) sent += chunk.length;
      else failed += chunk.length;
    } catch {
      failed += chunk.length;
    }
  }
  return { sent, failed, noKey: false };
}

/** Plain text as minimal HTML: escaped, links made clickable, one paragraph per blank-line block. */
export function textToHtml(text: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return text
    .split(/\n{2,}/)
    .map(
      (p) =>
        `<p>${esc(p)
          .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')
          .replace(/\n/g, "<br>")}</p>`
    )
    .join("\n");
}
