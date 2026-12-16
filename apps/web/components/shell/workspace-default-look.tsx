"use client";

/**
 * Looks (S5): a workspace's default look for new decks, in the workspace switcher's menu under the open workspace's
 * name: "Default style: Classic". It opens the look gallery; the look picked is saved on the workspace
 * (`PATCH /workspaces/:id { defaultLook }`, S4), and a new deck's card starts in it.
 *
 * The control shows only when the workspace says it has a default look (`GET /workspaces/:id` gives `defaultLook`) and
 * there is more than one look to choose from: until the API carries the field, nothing shows.
 */

import { useEffect, useState } from "react";
import { Palette } from "lucide-react";
import { DropdownMenuItem, toast } from "@simplesurface/ui";
import { LookGallery } from "@/components/simpleslides/look-gallery";
import { apiSlideLooks, useSlidesLines } from "@/lib/api-simpleslides";
import { apiWorkspaceLooks } from "@/lib/api-workspace-looks";
import {
  apiSetWorkspaceDefaultLook,
  apiWorkspaceDefaultLook,
  lookName,
  withWorkspaceLooks,
  type LookSummary,
} from "@/lib/looks";

export type DefaultLook = { look: string; looks: LookSummary[] };

/** The workspace's default look and the looks to pick from, read when `on` (the menu opened); null while unknown. */
export function useWorkspaceDefaultLook(workspaceId: string | null, on: boolean) {
  const [state, setState] = useState<DefaultLook | null>(null);
  useEffect(() => {
    if (!workspaceId || !on) return;
    let live = true;
    // Looks S7: the workspace's own looks (its templates) can be its default too, listed under "Your templates".
    void Promise.all([
      apiWorkspaceDefaultLook(workspaceId),
      apiSlideLooks(),
      // A workspace whose looks can't be read lists the Bench's alone.
      Promise.resolve()
        .then(() => apiWorkspaceLooks(workspaceId))
        .then(
          (r): unknown[] => (Array.isArray(r?.looks) ? r.looks : []),
          () => []
        ),
    ]).then(([look, bench, own]) => {
      const looks = withWorkspaceLooks(bench, own);
      if (live) setState(look && looks.length > 1 ? { look, looks } : null);
    });
    return () => {
      live = false;
    };
  }, [workspaceId, on]);
  useEffect(() => {
    if (!workspaceId) setState(null);
  }, [workspaceId]);
  return [state, setState] as const;
}

/** The menu item: "Default style: Classic". Mounted only while the menu is open. */
export function DefaultLookMenuItem({
  value,
  className,
  onSelect,
}: {
  value: DefaultLook;
  className: string;
  onSelect: () => void;
}) {
  const t = useSlidesLines();
  return (
    <DropdownMenuItem className={className} data-testid="switcher-default-look" onSelect={onSelect}>
      <Palette size={14} className="text-ink-light" aria-hidden />
      {t("look_default", { name: lookName(value.looks, value.look) })}
    </DropdownMenuItem>
  );
}

/** The gallery for the workspace's default look; the pick is saved, and a toast says what it does. */
export function DefaultLookDialog({
  open,
  onOpenChange,
  workspaceId,
  value,
  onSaved,
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  value: DefaultLook;
  onSaved: (look: string) => void;
  returnFocusTo?: () => HTMLElement | null | undefined;
}) {
  const t = useSlidesLines();
  const [busy, setBusy] = useState(false);
  return (
    <LookGallery
      open={open}
      onOpenChange={onOpenChange}
      looks={value.looks}
      current={value.look}
      title={t("look_default_title")}
      busy={busy}
      returnFocusTo={returnFocusTo}
      testId="workspace-default-look-gallery"
      onPick={(look) => {
        if (look === value.look) return;
        setBusy(true);
        void apiSetWorkspaceDefaultLook(workspaceId, look)
          .then(() => {
            onSaved(look);
            toast(t("look_default_saved", { name: lookName(value.looks, look) }));
          })
          .catch(() => toast(t("look_default_failed")))
          .finally(() => setBusy(false));
      }}
    />
  );
}
