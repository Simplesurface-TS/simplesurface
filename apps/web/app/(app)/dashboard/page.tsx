"use client";

/**
 * Home v3 — the signed-in Home screen (design: design-and-ux/mockups/home-v3,
 * CEO round 4). Full width, no sidebar: Moe's greeting, the box with
 * attachments, and the chips under it.
 *
 * Nothing runs from Home except a new workspace: sending always creates one
 * and opens Moe there with the message (lib/workspace-actions.ts). Chips and
 * the "You already have a workspace on this" line navigate or fill a box;
 * they never run anything. A chip about a recent workspace opens it with
 * Moe's box holding the chip's message (CEO, 22 Oct); a fresh idea fills
 * Home's box. Workspaces, templates and archived workspaces are
 * reached from the top-bar switcher (components/shell/workspace-switcher.tsx).
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth, useOrganization, useOrganizationList, useUser } from "@clerk/nextjs";
import { AlertCircle, ArrowUp, FileText, Loader2, Paperclip, X } from "lucide-react";
import { toast } from "@simplesurface/ui";
import { MOE_FILE_ACCEPT, MOE_MAX_FILES } from "@/components/workspace/moe-file-chips";
import { HomeChips } from "@/components/home/home-chips";
import { HomeSendKey } from "@/components/home/home-send-key";
import { MoeIcon } from "@/components/icons/moe-icon";
import { keydownSends, sendModeLabel, useMoeSendMode } from "@/lib/moe-send-mode";
import { useCommandsStore } from "@/lib/commands-store";
import { consumePublicDemoPromptIntent } from "@/lib/public-demo-prompt-intent";
import {
  PERSONAL_ORG_FAILED_LINE,
  PERSONAL_ORG_TRY_AGAIN,
  setUpWorkspaceOrg,
} from "@/lib/personal-org";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { COMMON_COPY, HOME_COPY, HOME_FILE_COPY, type PromptChip } from "@/lib/home/home-copy";
import { homeFileProblem } from "@/lib/home/home-files";
import {
  clearCancelledSend,
  consumeHomeNotice,
  readHomeDraft,
  readPendingSend,
  writeCancelledSend,
  writeHomeDraft,
  writePendingSend,
} from "@/lib/home/home-draft";
import {
  clearPrefillIntents,
  consumeWorkspaceLaunchIntent,
  writeWorkspaceLaunchIntent,
} from "@/lib/workspace-launch-intent";
import { recentWorkspaces, withChipText } from "@/lib/home/home-chips";
import { usePromptChips } from "@/lib/home/suggestions";
import { matchWorkspace } from "@/lib/home/workspace-match";
import {
  HomeFilesRejectedError,
  startWorkspaceFromHome,
  workspaceHref,
} from "@/lib/workspace-actions";

/** Images still upload into the new workspace (as the old dashboard allowed); Moe reads the rest. */
const HOME_FILE_ACCEPT = `${MOE_FILE_ACCEPT},.png,.jpg,.jpeg,.svg`;
/** If the workspace page hasn't taken over by now, the send is said to be slow (the box still holds the question). */
const SLOW_OPEN_MS = 20_000;

/** The workspace-match line waits for a pause in typing. */
const MATCH_DEBOUNCE_MS = 400;

export default function DashboardPage() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const { isLoaded: authLoaded, isSignedIn } = useAuth();
  const { user } = useUser();
  const firstName = user?.firstName ?? null;
  // Read inside the org bootstrap without re-running it whenever Clerk hands back a new user object.
  const userRef = useRef(user);
  userRef.current = user;
  const { isLoaded: orgLoaded, organization } = useOrganization();
  const { isLoaded: orgListLoaded, setActive } = useOrganizationList({
    userMemberships: { infinite: true },
  });

  const workspaces = useCommandsStore((s) => s.workspaces);
  const workspacesStatus = useCommandsStore((s) => s.workspacesStatus);

  const [orgBootstrapping, setOrgBootstrapping] = useState(false);
  const [orgBootstrapError, setOrgBootstrapError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [dragOver, setDragOver] = useState(false);
  const [matchText, setMatchText] = useState("");
  const [sendMode] = useMoeSendMode();
  /** Landing ask-box question waiting to auto-send once after sign-up (brief addendum 1). */
  const [landingAutoSend, setLandingAutoSend] = useState<string | null>(null);
  const landingAutoSendStarted = useRef(false);

  useEffect(() => {
    useWorkspaceStore.getState().setActiveWorkspace(null);
  }, []);

  useEffect(() => {
    if (!authLoaded || !isSignedIn) return;
    const staged = consumePublicDemoPromptIntent();
    // Walk P10 — what was typed comes back after following a link away and pressing Back.
    const draft = staged?.prompt ?? readHomeDraft();
    if (!draft) return;
    setPrompt((current) => current || draft);
    if (staged?.autoSend && staged.prompt) setLandingAutoSend(staged.prompt);
  }, [authLoaded, isSignedIn]);

  // Lost-send fix — a workspace that couldn't be opened sends the analyst back here with its question in the
  // box (above) and this one line saying what happened.
  useEffect(() => {
    const notice = consumeHomeNotice();
    if (notice) setHint(notice);
    // Back on Home: a chip's message that never reached its workspace (Back during the load) must not turn up
    // in Moe's box on a later visit there.
    clearPrefillIntents();
    // Review S-1 — back on Home with a send still pending (Back during the load): the question never reached
    // Moe, and it is in the box again. Disarm that workspace's launch intent so opening it later can't send the
    // question by itself; the next Send goes into that workspace (readPendingSend in send()).
    const pending = readPendingSend();
    if (pending) consumeWorkspaceLaunchIntent(pending.workspaceId);
  }, []);

  const slowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [slowOpen, setSlowOpen] = useState(false);
  useEffect(
    () => () => {
      if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
    },
    []
  );

  // A brand-new account has no org yet: make the personal one (staging #910 / launch A-N5: made on the server, marked
  // personal at the source, with the personal balance set up; or the company the user already belongs to).
  useEffect(() => {
    if (!authLoaded || !isSignedIn) return;
    if (!orgLoaded || !orgListLoaded) return;
    if (organization) return;
    if (orgBootstrapping) return;
    // A failed set-up waits for the banner's "Try again" (review S3): never a tight retry loop.
    if (orgBootstrapError) return;
    if (!setActive) return;
    setOrgBootstrapping(true);
    void (async () => {
      try {
        const orgName = firstName ? `${firstName}'s workspace` : "My workspace";
        // A few spaced-out attempts, then one plain line.
        await setUpWorkspaceOrg({
          name: orgName,
          setActive,
          reloadUser: () => userRef.current?.reload?.() ?? Promise.resolve(),
        });
      } catch {
        setOrgBootstrapError(PERSONAL_ORG_FAILED_LINE);
        setOrgBootstrapping(false);
      }
    })();
  }, [
    authLoaded,
    isSignedIn,
    orgLoaded,
    orgListLoaded,
    organization,
    orgBootstrapping,
    orgBootstrapError,
    setActive,
    firstName,
  ]);

  // Fresh list on every visit to Home (the chips and the match line read it). Walk P7 — one request: on a first load
  // the header's own fetch is joined (deduped in flight); only coming back to Home refetches a settled list.
  useEffect(() => {
    if (!authLoaded || !isSignedIn || !orgLoaded || !organization) return;
    const store = useCommandsStore.getState();
    if (store.workspacesStatus === "ok" || store.workspacesStatus === "error")
      void store.invalidateWorkspaces();
    else void store.loadWorkspaces();
  }, [authLoaded, isSignedIn, orgLoaded, organization]);

  // Landing sheet → sign-up: once the personal org exists, send the staged question exactly once.
  useEffect(() => {
    if (!landingAutoSend) return;
    if (!organization || orgBootstrapping || orgBootstrapError) return;
    if (landingAutoSendStarted.current || sendingRef.current) return;
    landingAutoSendStarted.current = true;
    const text = landingAutoSend;
    setLandingAutoSend(null);
    sendingRef.current = true;
    setSending(true);
    setPrompt(text);
    writeHomeDraft(text);
    void (async () => {
      try {
        const result = await startWorkspaceFromHome(text, [], readPendingSend());
        if (result.failed.length > 0) {
          toast(
            [
              HOME_FILE_COPY.summary(result.uploaded, result.uploaded + result.failed.length),
              ...result.failed.map((f) => f.problem),
            ].join(" ")
          );
        }
        writePendingSend({ workspaceId: result.workspaceId, prompt: text.trim() });
        clearCancelledSend();
        router.push(result.href);
        slowTimerRef.current = setTimeout(() => setSlowOpen(true), SLOW_OPEN_MS);
      } catch (err) {
        setHint(
          err instanceof HomeFilesRejectedError
            ? err.problems.join(" ")
            : err instanceof Error
              ? err.message
              : COMMON_COPY.failed
        );
        sendingRef.current = false;
        setSending(false);
        landingAutoSendStarted.current = false;
      }
    })();
  }, [landingAutoSend, organization, orgBootstrapping, orgBootstrapError, router]);

  useEffect(() => {
    const t = setTimeout(() => setMatchText(prompt), MATCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [prompt]);

  // Home v3 round 2 — the prompt chips come from Moe's suggestion engine (GET /moe/suggestions?where=home); on
  // "fixed" or any failure they are the fixed sets, rotating on refresh, as before (lib/home/suggestions.ts).
  // CEO, 22 Oct — every chip is the engine's (actions on the recent workspaces), and the last set this browser saw
  // shows at once while a fresh answer is fetched (cacheScope: kept per signed-in user).
  // A chip about a workspace that is no longer in the analyst's list (deleted, archived, access gone) never shows;
  // known once the list has loaded.
  const liveIds = useMemo(
    () =>
      workspacesStatus === "ok"
        ? new Set(recentWorkspaces(workspaces, workspaces.length).map((w) => w.id))
        : null,
    [workspaces, workspacesStatus]
  );
  const keep = useCallback(
    (chip: PromptChip) => !chip.workspaceId || !liveIds || liveIds.has(chip.workspaceId),
    [liveIds]
  );
  const prompts = usePromptChips({
    where: "home",
    enabled: authLoaded && Boolean(isSignedIn) && orgLoaded && Boolean(organization),
    cacheScope: user?.id ?? null,
    keep,
  });
  const listSettled = workspacesStatus === "ok" || workspacesStatus === "error";
  const firstVisit = listSettled ? recentWorkspaces(workspaces, 1).length === 0 : undefined;
  const match = useMemo(() => matchWorkspace(matchText, workspaces), [matchText, workspaces]);

  // Files are checked as they arrive (picked, dropped or pasted): a file Moe can't take is named in plain
  // words and never joins the box, so a send never starts with a bad file.
  const addFiles = (list: FileList | readonly File[] | null) => {
    const picked = Array.from(list ?? []);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (picked.length === 0) return;
    const problems: string[] = [];
    const ok = picked.filter((file) => {
      const problem = homeFileProblem(file);
      if (problem) problems.push(problem);
      return !problem;
    });
    const room = Math.max(0, MOE_MAX_FILES - files.length);
    if (ok.length > room)
      problems.push(
        HOME_COPY.tooManyFiles(
          MOE_MAX_FILES,
          ok.slice(room).map((f) => f.name)
        )
      );
    setHint(problems.length > 0 ? problems.join(" ") : null);
    if (ok.length > 0) setFiles((prev) => [...prev, ...ok.slice(0, room)]);
  };

  async function send(event?: FormEvent) {
    event?.preventDefault();
    // A ref, not state: two sends in the same tick (double-click, held Enter) still make one workspace.
    if (sendingRef.current) return;
    if (!prompt.trim() && files.length === 0) {
      setHint(HOME_COPY.emptyHint);
      textareaRef.current?.focus();
      return;
    }
    sendingRef.current = true;
    setSending(true);
    // The draft is saved as it stands: the question lives in this tab's storage until the workspace takes it.
    writeHomeDraft(prompt);
    let result: Awaited<ReturnType<typeof startWorkspaceFromHome>>;
    try {
      // Review S-1 — a workspace a previous send made but never reached is used again, not duplicated.
      result = await startWorkspaceFromHome(prompt, files, readPendingSend());
    } catch (err) {
      // Rejected files are named; anything else is already in plain words (workspace-actions.ts).
      setHint(
        err instanceof HomeFilesRejectedError
          ? err.problems.join(" ")
          : err instanceof Error
            ? err.message
            : COMMON_COPY.failed
      );
      sendingRef.current = false;
      setSending(false);
      return;
    }
    if (result.failed.length > 0) {
      toast(
        [
          HOME_FILE_COPY.summary(result.uploaded, result.uploaded + result.failed.length),
          ...result.failed.map((f) => f.problem),
        ].join(" ")
      );
    }
    // Lost-send fix — the box keeps the question and the send stays busy until the workspace page takes over
    // (this page unmounts). The draft in storage is cleared by the workspace once it has the question, and
    // put back with a line if it couldn't open (lib/workspace-open.ts).
    writePendingSend({ workspaceId: result.workspaceId, prompt: prompt.trim() });
    clearCancelledSend();
    router.push(result.href);
    // Walk F3 — a slow open (a cold start, a slow network) still lands: the launch intent stays armed, so the
    // workspace page runs the question once when it arrives. Home only says it is still opening, with Cancel.
    slowTimerRef.current = setTimeout(() => setSlowOpen(true), SLOW_OPEN_MS);
  }

  /**
   * Walk F3 — only an explicit Cancel (or a hard failure, lib/workspace-open.ts) gives the question back. Cancel
   * disarms the workspace's launch intent, supersedes the pending navigation with one to Home, and marks the send
   * cancelled so a late arrival of that workspace page goes back to Home instead of opening empty. The question
   * stays in the box; the next Send reuses that workspace (the pending send is kept).
   */
  const cancelSlowOpen = () => {
    const pending = readPendingSend();
    if (pending) {
      consumeWorkspaceLaunchIntent(pending.workspaceId);
      writeCancelledSend(pending.workspaceId);
    }
    setSlowOpen(false);
    sendingRef.current = false;
    setSending(false);
    setHint(HOME_COPY.openCancelled);
    router.replace("/dashboard");
    setTimeout(() => textareaRef.current?.focus(), 0);
  };

  const pickChip = (chip: PromptChip) => {
    prompts.notePicked();
    // A chip about a recent workspace opens it with Moe's box holding the message; nothing is sent, and Home's box
    // keeps what was typed.
    if (chip.workspaceId) {
      // Until the workspace list is in, a workspace chip waits (it shows as pending): it may name one that is gone.
      if (!liveIds) return;
      try {
        writeWorkspaceLaunchIntent(chip.workspaceId, { kind: "moe-prefill", prompt: chip.fill });
      } catch {
        // This tab's storage is full or off: the workspace still opens, without the message in Moe's box.
      }
      router.push(workspaceHref(chip.workspaceId));
      return;
    }
    // Review N-11 — what was typed stays; the chip's text goes on a new line after it.
    const next = withChipText(textareaRef.current?.value ?? prompt, chip.fill);
    setPrompt(next);
    writeHomeDraft(next);
    setHint(null);
    setTimeout(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.length, next.length);
    }, 0);
  };

  const onDrop = (e: DragEvent<HTMLFormElement>) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    setDragOver(false);
    addFiles(e.dataTransfer.files);
  };

  return (
    <main className="min-h-full overflow-y-auto bg-paper-cream text-ink-black">
      <div className="mx-auto w-full max-w-[720px] px-4 pb-16 pt-[clamp(40px,11vh,120px)] sm:px-6">
        {orgBootstrapError ? (
          <div
            role="alert"
            className="mb-6 flex items-start gap-3 rounded-[4px] border border-semantic-error/30 bg-semantic-error/10 px-4 py-3"
          >
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-semantic-error">
                {HOME_COPY.orgSetupFailed}
              </p>
              <p className="mt-0.5 truncate text-xs text-ink-medium">{orgBootstrapError}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                setOrgBootstrapError(null);
                setOrgBootstrapping(false);
              }}
              className="cursor-pointer text-xs font-medium text-semantic-error hover:underline"
            >
              {PERSONAL_ORG_TRY_AGAIN}
            </button>
          </div>
        ) : null}

        {/* "Ask **Moe**" then the octopus, centred over the box. The octopus is 1.35× the capitals' height (0.714em in
            this face) and its middle sits on the capitals' middle: a flex item's baseline is its bottom, so it drops by
            half the extra height. */}
        <h1 className="flex items-baseline justify-center gap-[0.4em] font-display text-[28px] font-normal leading-tight text-ink-black">
          {/* The box is named by the words alone ("Ask Moe"): Chrome reads aria-hidden content through aria-labelledby. */}
          <span id="home-greeting">
            {HOME_COPY.greetingAsk} <span className="font-semibold">{HOME_COPY.greetingMoe}</span>
          </span>
          <span aria-hidden className="relative top-[0.12em] block shrink-0">
            <MoeIcon className="block" style={{ width: "0.96em", height: "0.96em" }} />
          </span>
        </h1>

        {/* Files can be dropped on the box as well as picked with the paperclip (the keyboard path). */}
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
        <form
          onSubmit={(e) => void send(e)}
          onDragOver={(e) => {
            if (!e.dataTransfer?.types?.includes("Files")) return;
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
          data-testid="home-box"
          className={`relative mt-4 rounded-[6px] border bg-paper-white shadow-elevation-1 transition-colors duration-fast focus-within:border-accent-amber ${
            dragOver ? "border-accent-amber" : "border-paper-parchment"
          }`}
        >
          {files.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5 px-4 pt-2.5" aria-label={HOME_COPY.attachedFiles}>
              {files.map((file, i) => (
                <li
                  key={`${file.name}-${i}`}
                  className="inline-flex h-[26px] max-w-full items-center gap-1.5 rounded-full border border-paper-parchment bg-paper-cream pl-2 pr-1 text-[12px] text-ink-dark"
                >
                  <FileText size={12} className="shrink-0 text-ink-medium" aria-hidden />
                  <span className="max-w-[260px] truncate">{file.name}</span>
                  <button
                    type="button"
                    onClick={() => {
                      // Walk P1 — a file note is about the box as it was; removing a pill clears it.
                      setFiles((prev) => prev.filter((_, j) => j !== i));
                      setHint(null);
                    }}
                    aria-label={HOME_COPY.removeAttachment(file.name)}
                    className="grid h-4 w-4 place-items-center rounded-full text-ink-light hover:bg-paper-sand hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
                  >
                    <X size={11} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <textarea
            ref={textareaRef}
            aria-labelledby="home-greeting"
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value);
              writeHomeDraft(e.target.value);
              if (hint) setHint(null);
            }}
            onPaste={(e) => {
              // A file pasted into the box joins it like a picked one (same checks); text pastes as usual.
              const pasted = Array.from(e.clipboardData?.files ?? []);
              if (pasted.length === 0) return;
              e.preventDefault();
              addFiles(pasted);
            }}
            onKeyDown={(e) => {
              // The analyst's own send key (Enter, or Ctrl/Cmd+Enter), the same as in Moe's panel.
              if (keydownSends(e, sendMode)) {
                e.preventDefault();
                void send();
              }
            }}
            rows={4}
            placeholder={HOME_COPY.placeholder}
            data-testid="home-input"
            className="block min-h-[112px] w-full resize-y rounded-[6px] bg-transparent px-4 pb-12 pt-3 text-[14px] leading-[1.55] text-ink-black placeholder:text-ink-medium focus:outline-none"
          />
          <div className="absolute bottom-2.5 left-3 flex items-center">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label={HOME_COPY.attachLabel}
              title={HOME_COPY.attachLabel}
              className="grid h-7 w-7 place-items-center rounded-[6px] text-ink-light transition-colors hover:bg-paper-sand hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
            >
              <Paperclip size={15} aria-hidden />
            </button>
          </div>
          <HomeSendKey mode={sendMode} />
          <button
            type="submit"
            aria-label={HOME_COPY.sendLabel}
            title={HOME_COPY.sendTitle(sendModeLabel(sendMode))}
            disabled={sending}
            data-testid="home-send"
            className="absolute bottom-3 right-3 grid h-9 w-9 place-items-center rounded-full bg-ink-black text-paper-white shadow-elevation-1 transition-colors hover:bg-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {sending ? (
              <Loader2 size={16} className="animate-spin" aria-hidden />
            ) : (
              <ArrowUp size={16} aria-hidden />
            )}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept={HOME_FILE_ACCEPT}
            multiple
            className="hidden"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => addFiles(e.target.files)}
          />
        </form>

        {slowOpen ? (
          <p
            className="mt-2 flex items-center gap-2 text-[12.5px] text-ink-dark"
            role="status"
            data-testid="home-still-opening"
          >
            <Loader2 size={13} className="shrink-0 animate-spin text-ink-medium" aria-hidden />
            <span>{HOME_COPY.stillOpening}</span>
            <button
              type="button"
              onClick={cancelSlowOpen}
              className="font-medium text-ink-dark underline underline-offset-2 hover:text-ink-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
            >
              {HOME_COPY.cancelOpen}
            </button>
          </p>
        ) : null}

        {hint ? (
          // Walk S4 — ink text (9:1 on cream) with an amber mark, not amber text (2.8:1).
          <p
            className="mt-2 flex items-start gap-1.5 text-[12.5px] text-ink-dark"
            role="status"
            data-testid="home-hint"
          >
            <AlertCircle
              size={13}
              className="mt-[2px] shrink-0 text-accent-amber-dark"
              aria-hidden
            />
            <span>{hint}</span>
          </p>
        ) : null}

        <div aria-live="polite">
          {match ? (
            <p className="mt-2 text-[12.5px] text-ink-medium" data-testid="home-match">
              {HOME_COPY.matchLead}{" "}
              <Link
                href={workspaceHref(match.id)}
                className="text-ink-dark underline decoration-accent-amber-dark decoration-dotted decoration-[1.5px] underline-offset-[3px] hover:text-ink-black"
              >
                {match.name} →
              </Link>
            </p>
          ) : null}
        </div>

        {/* While the engine's first answer is on its way the chips are placeholders (up to 8 s). */}
        <HomeChips
          promptChips={prompts.chips}
          firstVisit={firstVisit}
          onPick={pickChip}
          holdWorkspaceChips={!liveIds}
          loadingCount={prompts.ready ? 0 : prompts.chips.length}
          onMore={() => prompts.refresh(prompts.chips.map((c) => c.text))}
          refreshing={prompts.refreshing}
          notice={prompts.notice}
        />
      </div>
    </main>
  );
}
