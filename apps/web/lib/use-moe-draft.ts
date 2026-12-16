"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { loadMoeDraft, saveMoeDraft } from "./moe-draft";

/**
 * The composer's text, with its draft kept per workspace (see moe-draft.ts). Restores the workspace's saved draft on
 * mount and persists keystrokes.
 *
 * When the workspace changes under a mounted composer the text is swapped for the new workspace's own draft in the
 * same render, before any effect runs. Swapping it in an effect left the old workspace's text in the box for one
 * commit, and the save effect wrote it under the new workspace's key: a draft typed in one workspace showed up in
 * another.
 */
export function useMoeDraft(
  workspaceId: string | undefined
): [string, Dispatch<SetStateAction<string>>] {
  const [input, setInput] = useState("");
  const [inputWorkspace, setInputWorkspace] = useState(workspaceId);
  if (inputWorkspace !== workspaceId) {
    setInputWorkspace(workspaceId);
    setInput(loadMoeDraft(workspaceId));
  }

  useEffect(() => {
    const draft = loadMoeDraft(workspaceId);
    if (draft) setInput((cur) => (cur.length === 0 ? draft : cur));
    // Mount only: a later workspace change is handled during render above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    saveMoeDraft(workspaceId, input);
  }, [workspaceId, input]);

  return [input, setInput];
}
