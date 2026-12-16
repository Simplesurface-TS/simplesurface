"use client";

/**
 * Collaboration V1: the collaboration screens' own UI state (People open, the Team thread open in the chat list or
 * as the panel over the page, the Can view line dismissed). Everything they show is real since K7: people
 * (lib/collab/people.ts), shared blocks (shared.ts), who is here (live.ts), Team and who pays (team.ts), check-out
 * (leases.ts).
 */

import { create } from "zustand";

interface CollabUi {
  peopleOpen: boolean;
  /** The Team thread open in the chat list. */
  teamOpen: boolean;
  /** The workspace whose Team panel is open over the page (the top bar's Team); null when closed. */
  teamPanelFor: string | null;
  viewLineDismissed: boolean;
}

interface CollabStore extends CollabUi {
  reset: () => void;
  setPeopleOpen: (open: boolean) => void;
  setTeamOpen: (open: boolean) => void;
  setTeamPanelFor: (workspaceId: string | null) => void;
  dismissViewLine: () => void;
}

const freshUi = (): CollabUi => ({
  peopleOpen: false,
  teamOpen: false,
  teamPanelFor: null,
  viewLineDismissed: false,
});

export const useCollabStore = create<CollabStore>()((set) => ({
  ...freshUi(),
  reset: () => set(freshUi()),
  setPeopleOpen: (open) => set({ peopleOpen: open }),
  setTeamOpen: (open) => set({ teamOpen: open }),
  setTeamPanelFor: (workspaceId) => set({ teamPanelFor: workspaceId }),
  dismissViewLine: () => set({ viewLineDismissed: true }),
}));
