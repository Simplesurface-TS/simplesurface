/**
 * Comms (cm-fb, cm-alert): the words of the two emails and the reply notice, and the small helpers the feedback and
 * notice routes share. Email goes out only from an explicit admin action: Reply on a piece of feedback, or "Also
 * email everyone?" on a serious notice.
 */
export const FEEDBACK_MAX_CHARS = 4000;
export const REPLY_MAX_CHARS = 4000;
export const NOTICE_TITLE_MAX_CHARS = 120;
export const NOTICE_BODY_MAX_CHARS = 1000;
/** A picture with feedback: PNG, JPEG or WebP, at most 5 MB. */
export const FEEDBACK_PICTURE_MAX_BYTES = 5 * 1024 * 1024;

export const REPLY_NOTICE_TITLE = "Reply to your feedback";

function appLink(): string {
  return (process.env.PUBLIC_WEB_URL || "https://app.simplesurface.ai").replace(/\/$/, "");
}

function greeting(name: string | null): string {
  const first = name?.trim().split(/\s+/)[0];
  return first ? `Hi ${first},` : "Hi,";
}

/** The email an analyst gets when the admin replies to their feedback. */
export function feedbackReplyEmail(args: { name: string | null; feedback: string; reply: string }) {
  return {
    subject: "We replied to your feedback",
    text: [
      greeting(args.name),
      `Thanks for telling us. You wrote:\n\n“${args.feedback.trim()}”`,
      `Our reply:\n\n${args.reply.trim()}`,
      "You can also read this reply in Simplesurface: open the bell at the top of the app.",
      `Simplesurface\n${appLink()}`,
    ].join("\n\n"),
  };
}

/** The email for a serious notice, sent only when the admin says "Also email everyone?". */
export function noticeEmail(args: { name: string | null; title: string; body: string }) {
  return {
    subject: `Simplesurface: ${args.title.trim()}`,
    text: [
      greeting(args.name),
      args.title.trim(),
      ...(args.body.trim() ? [args.body.trim()] : []),
      "You will also see this in the app while it lasts.",
      `Simplesurface\n${appLink()}`,
    ].join("\n\n"),
  };
}

/** The words of an answer: its text segments, joined. Cards, citations and the rest carry no words of their own. */
export function answerTextOf(segments: unknown, max = 4000): string {
  if (!Array.isArray(segments)) return "";
  const text = segments
    .map((s) =>
      s && typeof s === "object" && (s as { type?: unknown }).type === "text"
        ? String((s as { text?: unknown }).text ?? "")
        : ""
    )
    .join("")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
