"use client";

/**
 * Block-level "N sources" badge. Renders in the top-right of a
 * canvas block wrapper when the block has any cited sources.
 *
 * Click behaviour: opens the sources panel (if collapsed) and
 * sets a filter so the panel highlights only the sources this
 * block cites (other rows dim). Click again elsewhere (or the
 * filter chip ×) to clear.
 *
 * Hover: shows a native `title` tooltip listing the first 3
 * source titles. Kept as a native title (spec flagged "no complex
 * react-floating-ui setups") so Sprint 5 stays focused.
 */

import type { SessionSource } from "../../lib/sources-api";
import { useSourcesStore } from "../../lib/sources-store";

export interface BlockSourcesBadgeProps {
  /** Block id — used as artifact_id when setting the panel filter. */
  blockId: string;
  /**
   * The source_ids attached to this block (the `source_ids` field
   * Moe emitted on `create_block` / `write_to_block`). Empty → badge
   * renders nothing.
   */
  sourceIds: string[];
  /**
   * Hydrated sources from the current session, used to show titles
   * in the tooltip. When the panel hasn't fetched yet the tooltip
   * just lists the `[N]` ids.
   */
  sessionSources?: SessionSource[];
}

export function BlockSourcesBadge({
  blockId,
  sourceIds,
  sessionSources = [],
}: BlockSourcesBadgeProps) {
  // Sprint 12.5b (Day 2.1): the standalone sources panel was
  // retired — sources now appear as inline strips below each Moe
  // response. The badge still toggles the artifact filter (so a
  // future "highlight chips that back this block" pass can read it),
  // but no longer summons a panel surface.
  const setFilter = useSourcesStore((s) => s.setArtifactFilter);
  const filterArtifactId = useSourcesStore((s) => s.filterArtifactId);

  if (!sourceIds || sourceIds.length === 0) return null;

  const count = sourceIds.length;
  const active = filterArtifactId === blockId;
  const label = `${count} source${count === 1 ? "" : "s"}`;

  const titleList = sourceIds
    .slice(0, 3)
    .map((sid) => {
      const s = sessionSources.find((x) => x.source_id === sid);
      return s ? `${sid}: ${s.title}` : sid;
    })
    .join("\n");
  const tooltip = count > 3 ? `${titleList}\n… +${count - 3} more` : titleList;

  const handleClick = () => {
    if (active) {
      setFilter(null, null);
    } else {
      setFilter("block", blockId);
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={label}
      title={tooltip || label}
      data-testid="block-sources-badge"
      data-block-id={blockId}
      data-source-count={count}
      className={`inline-flex items-center gap-1 px-1.5 py-px text-[10px] font-mono rounded-sm border transition-colors ${
        active
          ? "bg-accent-amber text-paper-white border-accent-amber"
          : "bg-accent-amber/15 text-accent-amber-dark border-accent-amber/30 hover:bg-accent-amber/30"
      }`}
    >
      {label}
    </button>
  );
}
