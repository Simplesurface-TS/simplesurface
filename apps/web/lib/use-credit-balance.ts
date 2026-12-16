"use client";

/**
 * The analyst's balance from GET /user/credits, shared by the sidebar's balance chip and the account menu. Null until
 * loaded (and on a failed fetch: silent). Re-read:
 *   - after a top-up, or any charge this tab or another one saw end (lib/credits-events.ts: a stopped or failed
 *     answer, a file or workflow job's end, a filing's end);
 *   - when the tab comes back after a while away (lib/use-came-back.ts: at most once a minute), which is how the owner
 *     of a workspace that pays for its people sees a colleague's charge without a reload.
 *
 * A Moe turn's settlement says the new balance in its own frame (spend:settled `balanceUsd`): it shows at once, and
 * the read that follows confirms it (walk 11 Nov: the chip sat a whole answer behind while its read waited behind a
 * starting server). Only the newest read is kept, so an older answer landing late never puts an older balance back,
 * and a read that fails is tried once more.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "./api";
import { subscribeToCreditsRefresh, type CreditsRefreshDetail } from "./credits-events";
import { useCameBack } from "./use-came-back";

/** A failed read is tried once more after this long. */
export const BALANCE_RETRY_MS = 2_000;

export interface CreditsResponse {
  provisioned: boolean;
  /** Org-truthful-billing (PR1): which pool the balance describes. Absent on stale-cached responses; treated as
   * "user" (today's behaviour). */
  scope?: "user" | "org";
  /**
   * Money M2: the balance in US dollars, net of the part of a charge the ledger carries below a whole credit, so it
   * moves by the cents each line says. Below zero when the account is over.
   */
  balanceUsd?: number;
  /** False for an account whose own work is never charged (an admin, a free domain). */
  charged?: boolean;
}

export function useCreditBalance(): CreditsResponse | null {
  const { isLoaded, isSignedIn } = useAuth();
  const [data, setData] = useState<CreditsResponse | null>(null);
  const signedIn = Boolean(isLoaded && isSignedIn);
  /** Bumped by every read and every pushed balance: an answer is kept only while it is the newest. */
  const seq = useRef(0);

  const read = useCallback(
    (retry: boolean) => {
      if (!signedIn) return;
      const mine = ++seq.current;
      apiFetch<CreditsResponse>("/user/credits")
        .then((next) => {
          if (mine === seq.current) setData(next);
        })
        .catch(() => {
          // Silent - a transient API hiccup isn't worth chrome noise. Tried once more, unless something newer came.
          if (!retry || mine !== seq.current) return;
          setTimeout(() => {
            if (mine === seq.current) read(false);
          }, BALANCE_RETRY_MS);
        });
    },
    [signedIn]
  );
  const load = useCallback(() => read(true), [read]);

  const refresh = useCallback(
    (detail?: CreditsRefreshDetail) => {
      if (detail) {
        // The server's word on the balance as the charge settled: shown now (an older read in flight is dropped).
        seq.current += 1;
        setData((prev) => (prev ? { ...prev, balanceUsd: detail.balanceUsd } : prev));
      }
      load();
    },
    [load]
  );

  useEffect(() => {
    load();
  }, [load]);

  // Re-read the balance after a charge or top-up settles, in THIS tab or any other open tab (#27 cross-tab fix — see
  // lib/credits-events.ts).
  useEffect(() => subscribeToCreditsRefresh(refresh), [refresh]);
  useCameBack(load, signedIn);

  return data;
}
