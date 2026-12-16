/**
 * Default editorial prose styling, dependency-free (no typography
 * plugin in this app). Kept as one constant so docs/blog/legal render
 * consistently and callers can extend via `className`. Also applied to
 * the admin Tiptap body editor (studio/content-editor.tsx) so editing
 * looks like the published page; lives in its own file so the client
 * editor does not pull in server-only `sanitize-html`.
 */
export const MARKETING_PROSE_CLASS =
  "text-[16px] leading-[1.75] text-ink-dark " +
  "[&_h2]:font-display [&_h2]:text-[26px] [&_h2]:font-semibold [&_h2]:tracking-[-0.01em] [&_h2]:text-ink-black [&_h2]:mt-10 [&_h2]:mb-3 " +
  "[&_h3]:font-display [&_h3]:text-[20px] [&_h3]:font-semibold [&_h3]:text-ink-black [&_h3]:mt-8 [&_h3]:mb-2 " +
  "[&_p]:mb-4 [&_strong]:font-semibold [&_em]:italic " +
  "[&_a]:text-accent-cobalt [&_a]:underline [&_a]:underline-offset-2 hover:[&_a]:text-accent-cobalt/80 " +
  "[&_ul]:list-disc [&_ul]:pl-6 [&_ul]:mb-4 [&_ol]:list-decimal [&_ol]:pl-6 [&_ol]:mb-4 [&_li]:mb-1.5 " +
  "[&_blockquote]:border-l-2 [&_blockquote]:border-accent-amber [&_blockquote]:pl-4 [&_blockquote]:my-6 [&_blockquote]:font-italic [&_blockquote]:italic [&_blockquote]:text-ink-medium " +
  "[&_code]:font-mono [&_code]:text-[0.9em] [&_code]:bg-paper-sand [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded " +
  "[&_pre]:bg-paper-sand [&_pre]:text-[13px] [&_pre]:p-4 [&_pre]:rounded [&_pre]:overflow-x-auto [&_pre]:my-4 [&_pre_code]:bg-transparent [&_pre_code]:p-0 " +
  "[&_hr]:my-8 [&_hr]:border-paper-parchment";
