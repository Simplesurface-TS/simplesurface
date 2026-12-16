"use client";

/**
 * The workspace's default look for new decks, in the look gallery opened from a deck (Style → More styles…, help: Styles).
 * The gallery marks the default's card "Workspace default"; under the grid, "Use as workspace default" makes the deck's
 * look the default, with the same call and lines as the workspace switcher's "Default style: …"
 * (shell/workspace-default-look.tsx): `PATCH /workspaces/:id { defaultLook }`, then "New decks in this workspace will
 * use …" or "Couldn't save the default style. Try again.".
 *
 * Owners and editors only, as the API (a viewer is refused): anyone else is told who can change it instead. Nothing
 * shows while the workspace doesn't carry `defaultLook` (it can't be read, or the API is older).
 */

import { useEffect, useId, useState } from "react";
import { Button, toast } from "@simplesurface/ui";
import { useSlidesLines } from "@/lib/api-simpleslides";
import {
  apiSetWorkspaceDefaultLook,
  apiWorkspaceDefaultLookState,
  lookName,
  type LookSummary,
  type WorkspaceDefaultLookState,
} from "@/lib/looks";

/** The workspace's default look and whether this member may change it, read each time the gallery opens. */
export function useWorkspaceDefaultLookState(workspaceId: string | null, open: boolean) {
  const [state, setState] = useState<WorkspaceDefaultLookState | null>(null);
  useEffect(() => {
    if (!workspaceId || !open) return;
    let live = true;
    void apiWorkspaceDefaultLookState(workspaceId).then((s) => {
      if (live) setState(s);
    });
    return () => {
      live = false;
    };
  }, [workspaceId, open]);
  return [state, setState] as const;
}

/** Under the grid: "Use as workspace default" for the deck's look, while it isn't the default already. */
export function WorkspaceDefaultBar({
  workspaceId,
  looks,
  current,
  state,
  onSaved,
  testId,
}: {
  workspaceId: string;
  looks: LookSummary[];
  /** The deck's look: the one made the default. */
  current: string | undefined;
  state: WorkspaceDefaultLookState;
  onSaved: (look: string) => void;
  testId: string;
}) {
  const t = useSlidesLines();
  const [saving, setSaving] = useState(false);
  const hint = useId();
  if (!current || state.look === current) return null;
  if (!state.canSet)
    return (
      <p data-testid={`${testId}-default-locked`} className="text-[12px] text-ink-light">
        {t("look_default_owners_editors")}
      </p>
    );
  const name = lookName(looks, current);
  return (
    <div
      data-testid={`${testId}-default-bar`}
      className="flex flex-wrap items-center justify-between gap-2 border-t border-paper-parchment pt-3"
    >
      <p id={hint} className="min-w-0 flex-1 text-[12.5px] text-ink-medium">
        {t("look_use_as_default_body", { name })}
      </p>
      <Button
        type="button"
        size="xs"
        variant="secondary"
        aria-describedby={hint}
        disabled={saving}
        data-testid={`${testId}-use-as-default`}
        onClick={() => {
          setSaving(true);
          void apiSetWorkspaceDefaultLook(workspaceId, current)
            .then(() => {
              onSaved(current);
              toast(t("look_default_saved", { name }));
            })
            .catch(() => toast(t("look_default_failed")))
            .finally(() => setSaving(false));
        }}
      >
        {t("look_use_as_default")}
      </Button>
    </div>
  );
}
