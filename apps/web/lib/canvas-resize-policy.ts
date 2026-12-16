/**
 * Which canvas blocks the analyst can resize, and their limits (spec §2.4).
 *
 * `false` opts a block type out of resizing. A resizable block's stored width and height are its size: the node is
 * drawn at that size and the block's content fills it. Blocks that can't be resized size to their content.
 */
export interface ResizePolicy {
  minWidth: number;
  minHeight: number;
  maxWidth?: number;
  maxHeight?: number;
}

//   text = YES (Sprint 3 / E-2, was no), note = no, image = YES,
//   table = YES, chart = YES, group = YES, research-prompt = no,
//   skill-refusal = no.
export const RESIZE_POLICY: Record<string, ResizePolicy | false> = {
  text: { minWidth: 240, minHeight: 120 },
  note: false,
  table: { minWidth: 320, minHeight: 160 },
  image: { minWidth: 120, minHeight: 80 },
  chart: { minWidth: 280, minHeight: 200 },
  group: { minWidth: 240, minHeight: 120 },
  "research-prompt": false,
  "skill-refusal": false,
};
