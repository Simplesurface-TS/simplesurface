/**
 * 3.5.16: which deck's storyline is open beside the chat. A deck of 13 slides or more shows its outline section by
 * section in the chat; "Open the storyline" opens the whole outline in a pane beside the chat (storyline-pane.tsx),
 * where the analyst edits it as on the card (the card's own saves) and Moe changes it by offering a new card, which the
 * pane then follows. One pane at a time; it is not kept across a reload.
 */
import { create } from "zustand";

type StorylineState = {
  /** The deck card the pane shows, and the chat it sits in; null: closed. */
  open: { offerId: string; threadId: string } | null;
  show: (offerId: string, threadId: string) => void;
  /** A newer card of the same deck replaced the one shown (Moe changed the storyline): show it instead. */
  follow: (offerId: string) => void;
  close: () => void;
};

export const useStorylineStore = create<StorylineState>((set) => ({
  open: null,
  show: (offerId, threadId) => set({ open: { offerId, threadId } }),
  follow: (offerId) => set((s) => (s.open ? { open: { ...s.open, offerId } } : s)),
  close: () => set({ open: null }),
}));
