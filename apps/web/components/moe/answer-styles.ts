/**
 * The answer's typography (LEAD-CONTRACT §8.1): the answer is the only full-contrast text in the chat (ink-black);
 * everything around it (byline, working strip, lead line) is muted. Paragraphs and list items keep a comfortable
 * reading measure; tables keep their own width (they scroll in their box) with readable cells. Existing tokens only.
 *
 * Descendant selectors (`[&_table_td]`) outrank the classes the markdown components put on their own elements.
 */
export const ANSWER_PROSE = [
  "min-w-0 text-[13px] leading-[1.6] text-ink-black",
  "[&_p]:my-1.5 [&_p]:max-w-[68ch] [&_p]:text-ink-black",
  "[&_li]:max-w-[68ch] [&_li]:text-ink-black [&_li]:leading-[1.55]",
  "[&_h1]:mt-3 [&_h1]:mb-1 [&_h1]:text-[15px] [&_h1]:font-semibold [&_h1]:text-ink-black",
  "[&_h2]:mt-2.5 [&_h2]:mb-1 [&_h2]:text-[14px] [&_h2]:font-semibold [&_h2]:text-ink-black",
  "[&_h3]:mt-2 [&_h3]:mb-0.5 [&_h3]:text-[13px] [&_h3]:font-semibold [&_h3]:text-ink-black",
  "[&_strong]:font-semibold [&_strong]:text-ink-black",
  "[&_code]:rounded [&_code]:bg-paper-sand [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[12px]",
  "[&_a]:text-accent-amber-dark [&_a]:underline [&_a]:underline-offset-2",
  "[&_table]:text-[12.5px] [&_table_td]:text-ink-black [&_table_td]:leading-snug [&_table_th]:leading-snug",
].join(" ");
