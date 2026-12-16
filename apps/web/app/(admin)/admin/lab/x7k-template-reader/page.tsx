"use client";

/**
 * Secret admin POC — template reader.
 * Path is intentionally obscure and not linked from the admin nav.
 * Gate: platform admin via (admin) layout → GET /admin/me.
 */

import { useState } from "react";
import { API_URL, getActiveClerkToken } from "@/lib/api";

type Slot = {
  n: number;
  title: string;
  fit: "supported" | "approximate" | "unsupported";
  classic: { skeleton?: string; blocks?: string[]; message?: string; note: string };
};

type CompileResult = {
  name: string;
  displayName: string;
  shortDescription: string;
  slideCount: number;
  counts: { supported: number; approximate: number; unsupported: number };
  previewMarkdown: string;
  skillMarkdown: string;
  outlineSeed: { title: string; message?: string }[];
  mismatchReport: string[];
  slots: Slot[];
  themeTokens: Record<string, string>;
  /** PPTX only: the template's look as read (template-look.ts). */
  templateLook?: TemplateLook;
  /** PPTX only: the template's frame tokens (template-frame.ts), carried on the lab record beside the look's. */
  frameTokens?: Record<string, string>;
  /** PPTX only: the frame as read, with where each field came from. */
  templateFrame?: TemplateFrame;
  corePrinciple: string | null;
  disciplines: string[];
  interpretation: "openai" | "heuristic";
  interpretationModel?: string;
  interpretationError?: string;
};

type TemplateFrame = {
  tokens: Record<string, string>;
  reasons: Record<string, string>;
  slides: number;
  labelled: number;
};

/** The frame's fields, in reading order: title, label, rule, footer, ground, cover. */
const FRAME_ROWS: [string, string[]][] = [
  ["Title", ["titleFont", "titleWeight", "titleSize", "titleCase", "titleInk"]],
  [
    "Label above the title",
    [
      "eyebrow",
      "eyebrowCase",
      "eyebrowTracking",
      "eyebrowWeight",
      "eyebrowSize",
      "eyebrowInk",
      "eyebrowNumber",
    ],
  ],
  ["Rule", ["rule", "ruleInk", "ruleWeight", "divider"]],
  ["Footer", ["footerText", "pageNumber", "footerRule"]],
  ["Ground", ["paper", "bodySize"]],
  [
    "Cover",
    [
      "coverPaper",
      "coverInk",
      "coverTitleSize",
      "coverEyebrowInk",
      "coverSideBar",
      "coverPanel",
      "coverPanelW",
    ],
  ],
];

const isHex = (v: string | undefined) => !!v && /^#[0-9A-Fa-f]{6}$/.test(v);

function TemplateFramePanel({ frame }: { frame: TemplateFrame }) {
  const t = frame.tokens;
  return (
    <div className="rounded border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">Template frame</h3>
        <span className="rounded bg-gray-800 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-white">
          v{t.frameV ?? "?"}
        </span>
      </div>
      <p className="mt-1 text-xs text-gray-600">
        Read from {frame.slides} content slides ({frame.labelled} with their own section label). A
        lab Make draws this frame instead of ours: the title in its type, the label above it, its
        rule, its footer, its cover. Hover a value for where it came from.
      </p>
      <div className="mt-3 grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
        {FRAME_ROWS.map(([group, keys]) => (
          <div key={group}>
            <p className="font-medium text-gray-700">{group}</p>
            <ul className="mt-1 space-y-0.5">
              {keys
                .filter((k) => t[k] !== undefined)
                .map((k) => (
                  <li
                    key={k}
                    title={frame.reasons[k]}
                    className="flex items-center gap-2 text-gray-800"
                  >
                    <span className="w-32 shrink-0 font-mono text-[10px] text-gray-500">{k}</span>
                    {isHex(t[k]) ? (
                      <span
                        className="inline-block h-3 w-3 rounded-sm border border-gray-300"
                        style={{ background: t[k] }}
                      />
                    ) : null}
                    <span
                      style={k === "titleFont" ? { fontFamily: t[k], fontSize: 13 } : undefined}
                      className="truncate"
                    >
                      {t[k]}
                    </span>
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

type TemplateLook = {
  source: "theme" | "painted";
  why: string;
  themePath: string | null;
  scheme: Record<string, string>;
  tokens: Record<string, string>;
  reasons: Record<string, string>;
  slide: { widthPt: number; heightPt: number } | null;
  notes: string[];
  measureFont: string | null;
};

const ROLE_KEYS = [
  "paper",
  "ink",
  "titleInk",
  "eyebrowInk",
  "accent",
  "band",
  "bandInk",
  "tint",
  "series1",
  "series2",
  "series3",
  "series4",
  "series5",
  "series6",
];
const SCHEME_KEYS = [
  "dk1",
  "lt1",
  "dk2",
  "lt2",
  "accent1",
  "accent2",
  "accent3",
  "accent4",
  "accent5",
  "accent6",
];

function Swatch({ name, hex, title }: { name: string; hex: string; title?: string }) {
  return (
    <div className="flex w-20 flex-col items-start gap-1" title={title}>
      <span
        className="h-8 w-full rounded border border-gray-300"
        style={{ backgroundColor: hex }}
      />
      <span className="font-mono text-[10px] leading-tight text-gray-700">{name}</span>
      <span className="font-mono text-[10px] leading-tight text-gray-500">{hex}</span>
    </div>
  );
}

/** What the reader took from the template: the palette roles the lab Make draws in, the raw scheme, the fonts. */
function TemplateLookPanel({ look }: { look: TemplateLook }) {
  const t = look.tokens;
  return (
    <div className="rounded border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">Template look</h3>
        <span className="rounded bg-gray-800 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-white">
          from {look.source === "painted" ? "painted colours" : "theme"}
        </span>
      </div>
      <p className="mt-1 text-xs text-gray-600">{look.why}</p>
      <p className="mt-3 text-xs font-medium text-gray-700">Palette the lab Make draws in</p>
      <div className="mt-2 flex flex-wrap gap-3">
        {ROLE_KEYS.filter((k) => t[k]).map((k) => (
          <Swatch key={k} name={k} hex={t[k]!} title={look.reasons[k]} />
        ))}
      </div>
      <p className="mt-3 text-xs text-gray-800">
        Font: <span style={{ fontFamily: t.font }}>{t.font ?? "—"}</span>
        {t.headFont ? (
          <>
            {" "}
            · headings <span style={{ fontFamily: t.headFont }}>{t.headFont}</span>
          </>
        ) : null}
        {look.measureFont ? (
          <span className="text-amber-800"> · measured as {look.measureFont}</span>
        ) : null}
        {look.slide ? (
          <span className="text-gray-500">
            {" "}
            · slide {look.slide.widthPt}×{look.slide.heightPt} pt
          </span>
        ) : null}
      </p>
      <p className="mt-3 text-xs font-medium text-gray-700">
        Theme scheme as read{look.themePath ? ` (${look.themePath})` : ""}
        {look.scheme.minorFont || look.scheme.majorFont
          ? ` · fonts ${look.scheme.majorFont ?? "—"} / ${look.scheme.minorFont ?? "—"}`
          : ""}
      </p>
      <div className="mt-2 flex flex-wrap gap-3">
        {SCHEME_KEYS.filter((k) => look.scheme[k]).map((k) => (
          <Swatch key={k} name={k} hex={look.scheme[k]!} />
        ))}
      </div>
      {look.notes.length ? (
        <ul className="mt-3 list-disc pl-5 text-xs text-amber-800">
          {look.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const fitColor: Record<Slot["fit"], string> = {
  supported: "#166534",
  approximate: "#92400e",
  unsupported: "#991b1b",
};

type SeedOk = {
  offerId: string;
  workspaceId: string;
  threadId: string;
  openPath: string;
  rowCount: number;
  note?: string;
  skillApplied?: boolean;
};

export default function TemplateReaderPocPage() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CompileResult | null>(null);
  const [tab, setTab] = useState<"preview" | "skill" | "outline" | "slots">("preview");
  const [threadPaste, setThreadPaste] = useState("");
  const [seedTitle, setSeedTitle] = useState("");
  const [applySkill, setApplySkill] = useState(true);
  const [seedJobs, setSeedJobs] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [seedError, setSeedError] = useState<string | null>(null);
  const [seedOk, setSeedOk] = useState<SeedOk | null>(null);
  const [sourceOfferId, setSourceOfferId] = useState("");
  const [cloneTitle, setCloneTitle] = useState("Inference procurement brief");
  const [cloneArm, setCloneArm] = useState<"skill" | "clear" | "force">("clear");
  const [seedRows, setSeedRows] = useState(12);
  const [cloneStart, setCloneStart] = useState(true);
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const [cloneOk, setCloneOk] = useState<Record<string, unknown> | null>(null);
  const [gradeJobIds, setGradeJobIds] = useState("");
  const [grading, setGrading] = useState(false);
  const [gradeError, setGradeError] = useState<string | null>(null);
  const [gradeOk, setGradeOk] = useState<Record<string, unknown> | null>(null);

  async function onFile(file: File | null) {
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    setSeedOk(null);
    setSeedError(null);
    try {
      const token = await getActiveClerkToken();
      if (!token) throw new Error("Not signed in");
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`${API_URL}/admin/lab/template-reader/compile`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof body.hint === "string"
            ? `${body.error}: ${body.hint}`
            : body.error || `HTTP ${res.status}`
        );
      }
      const compiled = body.result as CompileResult;
      setResult(compiled);
      setSeedTitle(compiled.displayName || "");
      setTab("preview");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Compile failed");
    } finally {
      setBusy(false);
    }
  }

  async function onSeed() {
    if (!result) return;
    setSeeding(true);
    setSeedError(null);
    setSeedOk(null);
    try {
      const token = await getActiveClerkToken();
      if (!token) throw new Error("Not signed in");
      const path = seedJobs
        ? "/admin/lab/template-reader/seed-jobs"
        : "/admin/lab/template-reader/seed";
      const res = await fetch(`${API_URL}${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          thread: threadPaste.trim(),
          title: seedTitle.trim() || result.displayName,
          outlineSeed: result.outlineSeed,
          slots: result.slots,
          applySkill: seedJobs ? false : applySkill,
          themeTokens: result.themeTokens,
          ...(result.frameTokens ? { frameTokens: result.frameTokens } : {}),
          disciplines: result.disciplines,
          corePrinciple: result.corePrinciple,
          ...(seedJobs ? { rows: seedRows } : {}),
          ...(!seedJobs && applySkill && result.skillMarkdown
            ? { skillMarkdown: result.skillMarkdown }
            : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof body.hint === "string"
            ? `${body.error}: ${body.hint}`
            : typeof body.message === "string"
              ? `${body.error}: ${body.message}`
              : body.error || `HTTP ${res.status}`
        );
      }
      setSeedOk({
        offerId: body.offerId,
        workspaceId: body.workspaceId,
        threadId: body.threadId,
        openPath: body.openPath,
        rowCount: body.rowCount,
        note: body.note,
        skillApplied: !!body.skillApplied,
      });
      if (typeof body.offerId === "string") setSourceOfferId(body.offerId);
    } catch (err) {
      setSeedError(err instanceof Error ? err.message : "Seed failed");
    } finally {
      setSeeding(false);
    }
  }

  /** One researched card cloned three times (none / template / forced), each started: the job ids per arm. */
  async function onCloneArms() {
    setCloning(true);
    setCloneError(null);
    setCloneOk(null);
    try {
      const token = await getActiveClerkToken();
      if (!token) throw new Error("Not signed in");
      const res = await fetch(`${API_URL}/admin/lab/template-reader/clone-make`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceOfferId: sourceOfferId.trim(),
          title: cloneTitle.trim() || "Inference procurement brief",
          arms: ["none", "template", "forced"],
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(
          body.hint ? `${body.error}: ${body.hint}` : body.error || `HTTP ${res.status}`
        );
      setCloneOk(body);
      const ids = (Array.isArray(body.arms) ? body.arms : [])
        .map((a: { jobId?: unknown }) => a.jobId)
        .filter((x: unknown): x is string => typeof x === "string" && !!x);
      if (ids.length) setGradeJobIds((prev) => [prev.trim(), ...ids].filter(Boolean).join("\n"));
    } catch (err) {
      setCloneError(err instanceof Error ? err.message : "Clone-make failed");
    } finally {
      setCloning(false);
    }
  }

  async function onCloneMake() {
    setCloning(true);
    setCloneError(null);
    setCloneOk(null);
    try {
      const token = await getActiveClerkToken();
      if (!token) throw new Error("Not signed in");
      const res = await fetch(`${API_URL}/admin/lab/template-reader/clone-make`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          sourceOfferId: sourceOfferId.trim(),
          title: cloneTitle.trim() || "Inference procurement brief",
          start: cloneStart,
          ...(cloneArm === "force"
            ? { skillClear: true, labForceLayout: true }
            : cloneArm === "clear"
              ? { skillClear: true }
              : { skillMarkdown: result?.skillMarkdown ?? "" }),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof body.hint === "string"
            ? `${body.error}: ${body.hint}`
            : typeof body.message === "string"
              ? `${body.error}: ${body.message}`
              : body.error || `HTTP ${res.status}`
        );
      }
      setCloneOk(body);
      if (typeof body.jobId === "string" && body.jobId) {
        setGradeJobIds((prev) =>
          prev.trim() ? `${prev.trim()}\n${body.jobId}` : String(body.jobId)
        );
      }
    } catch (err) {
      setCloneError(err instanceof Error ? err.message : "Clone-make failed");
    } finally {
      setCloning(false);
    }
  }

  async function onGrade() {
    if (!result) return;
    setGrading(true);
    setGradeError(null);
    setGradeOk(null);
    try {
      const token = await getActiveClerkToken();
      if (!token) throw new Error("Not signed in");
      const jobIds = gradeJobIds
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch(`${API_URL}/admin/lab/template-reader/grade`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        // The template's look tokens too: a none-arm job has no record, and is still held against the template.
        body: JSON.stringify({
          jobIds,
          slots: result.slots,
          themeTokens: result.themeTokens,
          ...(result.frameTokens ? { frameTokens: result.frameTokens } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof body.hint === "string"
            ? `${body.error}: ${body.hint}`
            : body.error || `HTTP ${res.status}`
        );
      }
      setGradeOk(body);
    } catch (err) {
      setGradeError(err instanceof Error ? err.message : "Grade failed");
    } finally {
      setGrading(false);
    }
  }

  function download(filename: string, text: string) {
    const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 text-sm text-gray-900">
      <p className="mb-1 font-mono text-xs uppercase tracking-widest text-red-700">
        Admin lab · POC · not in nav
      </p>
      <h1 className="text-2xl font-semibold tracking-tight">Template reader</h1>
      <p className="mt-2 max-w-2xl text-gray-600">
        Upload a Genspark-style skill zip (<code className="text-xs">SKILL.md</code> + HTML deck) or
        a <code className="text-xs">.pptx</code>. Compiles a Classic-capability map, skill draft,
        and outline seed (parse is deterministic; OpenAI interprets titles and slots). Does not
        publish to Bench or change Moe globally. PDF is not a template input here.
      </p>

      <div className="mt-6 flex flex-wrap items-center gap-3 rounded-md border border-dashed border-gray-300 bg-white p-4">
        <input
          type="file"
          accept=".zip,.pptx,application/zip,application/vnd.openxmlformats-officedocument.presentationml.presentation"
          disabled={busy}
          onChange={(e) => void onFile(e.target.files?.[0] ?? null)}
        />
        {busy ? (
          <span className="text-gray-500">Parsing, then interpreting with OpenAI…</span>
        ) : null}
      </div>

      {error ? (
        <p className="mt-4 rounded border border-red-200 bg-red-50 px-3 py-2 text-red-800">
          {error}
        </p>
      ) : null}

      {result ? (
        <div className="mt-8 space-y-4">
          <div className="rounded border border-gray-200 bg-white p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-medium">{result.displayName}</h2>
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-white ${
                  result.interpretation === "openai" ? "bg-blue-800" : "bg-gray-500"
                }`}
              >
                {result.interpretation === "openai"
                  ? `OpenAI${result.interpretationModel ? ` · ${result.interpretationModel}` : ""}`
                  : "Heuristic only"}
              </span>
            </div>
            {result.shortDescription ? (
              <p className="mt-1 text-gray-600">{result.shortDescription}</p>
            ) : null}
            <p className="mt-3 font-mono text-xs text-gray-500">
              {result.slideCount} slides · supported {result.counts.supported} · approximate{" "}
              {result.counts.approximate} · unsupported {result.counts.unsupported}
            </p>
            {result.interpretation === "heuristic" && result.interpretationError ? (
              <p className="mt-2 text-xs text-amber-800">
                Fell back to heuristics: {result.interpretationError}
              </p>
            ) : null}
            {result.corePrinciple ? (
              <p className="mt-3 text-gray-800">{result.corePrinciple}</p>
            ) : null}
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                className="rounded bg-gray-900 px-3 py-1.5 text-white"
                onClick={() => download(`${result.name}-SKILL.md`, result.skillMarkdown)}
              >
                Download skill draft
              </button>
              <button
                type="button"
                className="rounded border border-gray-300 bg-white px-3 py-1.5"
                onClick={() =>
                  download(
                    `${result.name}-outline.json`,
                    JSON.stringify(result.outlineSeed, null, 2)
                  )
                }
              >
                Download outline seed
              </button>
            </div>
          </div>

          {result.templateLook || result.templateFrame ? (
            <div className="grid gap-4 lg:grid-cols-2">
              {result.templateLook ? <TemplateLookPanel look={result.templateLook} /> : null}
              {result.templateFrame ? <TemplateFramePanel frame={result.templateFrame} /> : null}
            </div>
          ) : null}

          <div className="rounded border border-dashed border-gray-300 bg-white p-4">
            <h3 className="font-medium">Seed first outline into a chat</h3>
            <p className="mt-1 text-xs text-gray-600">
              Posts a real <code className="text-[10px]">firstOutline</code> deck offer into a chat
              you own (same path as make_file). When skill is on, the skill draft rides this offer
              into Make as a Classic overlay for that deck only — not Bench. Sign off → Research it
              → then Make slides.
            </p>
            <label className="mt-3 block text-xs text-gray-500">
              Workspace chat URL or thread UUID
              <input
                type="text"
                className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 text-sm text-gray-900"
                placeholder="Paste URL or thread id…"
                value={threadPaste}
                disabled={seeding}
                onChange={(e) => setThreadPaste(e.target.value)}
              />
            </label>
            <label className="mt-2 block text-xs text-gray-500">
              Deck title
              <input
                type="text"
                className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 text-sm text-gray-900"
                value={seedTitle}
                disabled={seeding}
                onChange={(e) => setSeedTitle(e.target.value)}
              />
            </label>
            <label className="mt-3 flex items-start gap-2 text-xs text-gray-700">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={seedJobs}
                disabled={seeding}
                onChange={(e) => setSeedJobs(e.target.checked)}
              />
              <span>
                Seed jobs (Experiment 2): neutral titles + layout on rows (no skill by default)
              </span>
            </label>
            <label className="mt-2 flex items-center gap-2 text-xs text-gray-700">
              Rows (seed jobs: the template&apos;s storyline, in its order)
              <input
                type="number"
                min={1}
                max={30}
                className="w-16 rounded border border-gray-300 px-2 py-1 text-sm text-gray-900"
                value={seedRows}
                disabled={seeding || !seedJobs}
                onChange={(e) =>
                  setSeedRows(Math.max(1, Math.min(30, Number(e.target.value) || 12)))
                }
              />
            </label>
            <label className="mt-3 flex items-start gap-2 text-xs text-gray-700">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={applySkill}
                disabled={seeding || seedJobs}
                onChange={(e) => setApplySkill(e.target.checked)}
              />
              <span>
                Apply skill draft to Make (this offer only)
                {!result.skillMarkdown ? (
                  <span className="text-amber-800"> — compile has no skill draft</span>
                ) : null}
              </span>
            </label>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="rounded bg-blue-800 px-3 py-1.5 text-white disabled:opacity-50"
                disabled={seeding || !threadPaste.trim()}
                onClick={() => void onSeed()}
              >
                {seeding ? "Seeding…" : seedJobs ? "Seed job-title offer" : "Seed outline offer"}
              </button>
              {seedOk ? (
                <a
                  href={seedOk.openPath}
                  className="rounded border border-gray-300 bg-white px-3 py-1.5 text-gray-900"
                >
                  Open chat
                </a>
              ) : null}
            </div>
            {seedError ? <p className="mt-2 text-xs text-red-800">{seedError}</p> : null}
            {seedOk ? (
              <p className="mt-2 font-mono text-[11px] text-gray-600">
                offer {seedOk.offerId} · {seedOk.rowCount} rows · thread {seedOk.threadId}
                {seedOk.skillApplied != null
                  ? ` · skill ${seedOk.skillApplied ? "on" : "off"}`
                  : ""}
                {seedOk.note ? (
                  <>
                    <br />
                    {seedOk.note}
                  </>
                ) : null}
              </p>
            ) : null}
          </div>

          <div className="rounded border border-dashed border-gray-300 bg-white p-4">
            <h3 className="font-medium">Clone Make (matched A/B)</h3>
            <p className="mt-1 text-xs text-gray-600">
              After Research on a seed card, paste that researched offer id. Clones onto the same
              thread with a neutral title. Arms: default (layout as planner default), skill overlay,
              or force layout (third arm). Start optional.
            </p>
            <label className="mt-3 block text-xs text-gray-500">
              Source offer id (researched)
              <input
                type="text"
                className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 font-mono text-sm text-gray-900"
                value={sourceOfferId}
                disabled={cloning}
                onChange={(e) => setSourceOfferId(e.target.value)}
              />
            </label>
            <label className="mt-2 block text-xs text-gray-500">
              Neutral deck title
              <input
                type="text"
                className="mt-1 w-full rounded border border-gray-300 px-2 py-1.5 text-sm text-gray-900"
                value={cloneTitle}
                disabled={cloning}
                onChange={(e) => setCloneTitle(e.target.value)}
              />
            </label>
            <div className="mt-3 flex flex-wrap gap-4 text-xs text-gray-700">
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="cloneArm"
                  checked={cloneArm === "clear"}
                  disabled={cloning}
                  onChange={() => setCloneArm("clear")}
                />
                default (layout as default; model may depart)
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="cloneArm"
                  checked={cloneArm === "skill"}
                  disabled={cloning}
                  onChange={() => setCloneArm("skill")}
                />
                skillMarkdown (from compile)
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="radio"
                  name="cloneArm"
                  checked={cloneArm === "force"}
                  disabled={cloning}
                  onChange={() => setCloneArm("force")}
                />
                force layout (third arm)
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={cloneStart}
                  disabled={cloning}
                  onChange={(e) => setCloneStart(e.target.checked)}
                />
                start Make immediately
              </label>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="rounded bg-emerald-800 px-3 py-1.5 text-white disabled:opacity-50"
                disabled={cloning || !sourceOfferId.trim()}
                onClick={() => void onCloneMake()}
              >
                {cloning ? "Cloning…" : "Clone Make"}
              </button>
              <button
                type="button"
                className="rounded border border-emerald-800 bg-white px-3 py-1.5 text-emerald-900 disabled:opacity-50"
                disabled={cloning || !sourceOfferId.trim()}
                onClick={() => void onCloneArms()}
              >
                Three arms: none · template · forced
              </button>
            </div>
            {cloneError ? <p className="mt-2 text-xs text-red-800">{cloneError}</p> : null}
            {cloneOk ? (
              <pre className="mt-2 overflow-auto rounded border border-gray-200 bg-gray-50 p-2 font-mono text-[11px]">
                {JSON.stringify(cloneOk, null, 2)}
              </pre>
            ) : null}
          </div>

          <div className="rounded border border-dashed border-gray-300 bg-white p-4">
            <h3 className="font-medium">Grade jobs vs slots</h3>
            <p className="mt-1 text-xs text-gray-600">
              Paste job ids (one per line). Reports follow rate, departures ± reason, thin slides
              from labVerify, plus skeleton/block grade vs this compile&apos;s slots.
            </p>
            <textarea
              className="mt-3 w-full rounded border border-gray-300 px-2 py-1.5 font-mono text-xs text-gray-900"
              rows={4}
              placeholder="job uuid…"
              value={gradeJobIds}
              disabled={grading}
              onChange={(e) => setGradeJobIds(e.target.value)}
            />
            <button
              type="button"
              className="mt-2 rounded bg-gray-900 px-3 py-1.5 text-white disabled:opacity-50"
              disabled={grading || !gradeJobIds.trim()}
              onClick={() => void onGrade()}
            >
              {grading ? "Grading…" : "Grade"}
            </button>
            {gradeError ? <p className="mt-2 text-xs text-red-800">{gradeError}</p> : null}
            {gradeOk ? (
              <pre className="mt-2 max-h-96 overflow-auto rounded border border-gray-200 bg-gray-50 p-2 font-mono text-[11px]">
                {JSON.stringify(gradeOk, null, 2)}
              </pre>
            ) : null}
          </div>

          <div className="flex gap-2 border-b border-gray-200">
            {(
              [
                ["preview", "What I learned"],
                ["slots", "Slots"],
                ["skill", "Skill draft"],
                ["outline", "Outline seed"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`px-3 py-2 ${tab === id ? "border-b-2 border-gray-900 font-medium" : "text-gray-500"}`}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "preview" ? (
            <pre className="overflow-auto whitespace-pre-wrap rounded border border-gray-200 bg-gray-50 p-4 text-xs leading-relaxed">
              {result.previewMarkdown}
            </pre>
          ) : null}

          {tab === "skill" ? (
            <pre className="overflow-auto whitespace-pre-wrap rounded border border-gray-200 bg-gray-50 p-4 text-xs leading-relaxed">
              {result.skillMarkdown}
            </pre>
          ) : null}

          {tab === "outline" ? (
            <pre className="overflow-auto whitespace-pre-wrap rounded border border-gray-200 bg-gray-50 p-4 text-xs leading-relaxed">
              {JSON.stringify(result.outlineSeed, null, 2)}
            </pre>
          ) : null}

          {tab === "slots" ? (
            <div className="space-y-2">
              {result.slots.map((s) => (
                <div key={s.n} className="rounded border border-gray-200 bg-white p-3">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="font-mono text-xs text-gray-500">
                      {String(s.n).padStart(2, "0")}
                    </span>
                    <span className="font-medium">{s.title}</span>
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-white"
                      style={{ background: fitColor[s.fit] }}
                    >
                      {s.fit}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-gray-600">
                    {[s.classic.skeleton, ...(s.classic.blocks ?? [])]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                    {s.classic.message ? ` · message:${s.classic.message}` : ""}
                  </p>
                  <p className="mt-1 text-xs text-gray-500">{s.classic.note}</p>
                </div>
              ))}
              <div className="rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                <p className="font-medium">Mismatch report</p>
                <ul className="mt-1 list-disc pl-4">
                  {result.mismatchReport.map((g) => (
                    <li key={g}>{g}</li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
