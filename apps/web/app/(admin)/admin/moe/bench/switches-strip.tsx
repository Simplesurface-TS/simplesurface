"use client";

/**
 * The bench's switches (A4): parts of Moe turned on or off for everyone in one click, today image drawing. A flip
 * publishes a new content version that changes only that key, straight to live (no draft, no tests: Joshua's decision),
 * so it shows in Versions and rolls back like any publish. Turning a part off asks first, in our own dialog.
 */

import { useCallback, useEffect, useState } from "react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";

import { errorLine } from "@/lib/moe-bench/bench-api";
import { Caps, Seg, segClass } from "./bench-ui";
import {
  flipSwitch,
  getSwitches,
  publishRefusal,
  routesMissing,
  type ContentSwitch,
} from "@/lib/moe-bench/content-api";

export const SWITCH_COPY = {
  heading: "Switches",
  offTitle: (label: string) => `Turn ${label.toLowerCase()} off for everyone?`,
  offBody:
    "Moe stops using it in every chat from the next question. This publishes a new version you can roll back in Versions.",
  offConfirm: "Turn off",
  moved: "Someone published just now. Here is the latest; try again.",
  storeOff: "The content store is off on this server, so switches can't change here.",
  noPermission: "Switching needs the publish permission.",
} as const;

export function SwitchesStrip({
  enabled,
  canPublish = true,
  liveVersion,
  onPublished,
}: {
  /** Signed in: the strip loads only then. */
  enabled: boolean;
  /** A flip publishes, so it needs the publish permission (A3); without it the strip shows the state, read only. */
  canPublish?: boolean;
  /** The content store's live version: a publish or rollback elsewhere on the bench reloads the strip. */
  liveVersion: number | null;
  /** After a flip: the bench reloads its content store and Versions. */
  onPublished: () => void;
}) {
  const [switches, setSwitches] = useState<ContentSwitch[] | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [storeOn, setStoreOn] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<ContentSwitch | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await getSwitches();
      setSwitches(res.switches);
      setVersion(res.liveVersion);
      setStoreOn(res.storeOn);
    } catch (err) {
      if (routesMissing(err)) setMissing(true);
      else setLine(errorLine(err, "Could not load the switches."));
    }
  }, []);

  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load, liveVersion]);

  const flip = useCallback(
    async (s: ContentSwitch, on: boolean) => {
      if (version === null) return;
      setBusy(s.id);
      setLine(null);
      try {
        await flipSwitch({ id: s.id, on, expectedVersion: version });
        await load();
        onPublished();
      } catch (err) {
        const r = publishRefusal(err);
        if (r.kind === "moved") {
          setLine(SWITCH_COPY.moved);
          await load();
        } else if (r.kind === "store_off") setLine(SWITCH_COPY.storeOff);
        else setLine(errorLine(err, `Could not change ${s.label.toLowerCase()}.`));
      } finally {
        setBusy(null);
      }
    },
    [version, load, onPublished]
  );

  if (missing || !switches?.length) return null;

  return (
    <div data-testid="switches-strip" className="flex flex-wrap items-center gap-2.5">
      <Caps>{SWITCH_COPY.heading}</Caps>
      {switches.map((s) => (
        <div key={s.id} className="flex items-center gap-1.5">
          <span className="text-[13px] text-[var(--bench-ink-2)]">{s.label}</span>
          <Seg label={s.label}>
            {([true, false] as const).map((on) => (
              <button
                key={String(on)}
                type="button"
                aria-pressed={s.on === on}
                disabled={!storeOn || !canPublish || busy === s.id}
                title={canPublish ? undefined : SWITCH_COPY.noPermission}
                onClick={() => {
                  if (s.on === on) return;
                  if (on) void flip(s, true);
                  else setAsking(s);
                }}
                className={`${segClass(s.on === on)} px-3 disabled:cursor-not-allowed disabled:opacity-60`}
              >
                {on ? "On" : "Off"}
              </button>
            ))}
          </Seg>
        </div>
      ))}
      {line ? (
        <span role="status" className="text-xs text-[var(--bench-red-ink)]">
          {line}
        </span>
      ) : null}
      <ConfirmDialog
        open={!!asking}
        title={asking ? SWITCH_COPY.offTitle(asking.label) : ""}
        description={SWITCH_COPY.offBody}
        confirmLabel={SWITCH_COPY.offConfirm}
        busy={!!busy}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          const s = asking;
          setAsking(null);
          if (s) void flip(s, false);
        }}
        testId="switch-confirm"
      />
    </div>
  );
}
