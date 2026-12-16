/**
 * Shared by the new Bench's screen tests. Each test file mocks `@/lib/api` itself (vi.mock is hoisted per test file)
 * and hands its mock here.
 *
 * `fakeContent` answers the content routes from a small in-memory store (keys with their real metadata, your drafts,
 * versions), and records every call, so a test can check what was sent: a publish's body, that the discard-all route
 * is never called.
 */

import { act, render, screen } from "@testing-library/react";
import { createElement } from "react";
import {
  contentKeyMeta,
  type BenchRunListItem,
  type ContentKeyRow,
  type ContentKeysResponse,
  type ContentTestResult,
  type VersionRow,
} from "@simplesurface/shared";
import type { Mock } from "vitest";

import MoeBenchNextPage from "../page";

export const EMPTY_KEYS: ContentKeysResponse = {
  liveVersion: 1,
  storeOn: true,
  canPublish: true,
  keys: [],
};

/** One mocked route: a path pattern and its answer (a thrown error is the route's failure). */
export type Route = [RegExp, (path: string, init?: { method?: string; body?: string }) => unknown];

/**
 * Answers the keys route with `keys`, Check a run's reads with nothing (no bench runs, no bench workspaces) unless
 * `routes` answer them first, and `routes` in order; any other route is a 404.
 */
export function answerKeys(
  apiFetch: Mock,
  keys: ContentKeysResponse = EMPTY_KEYS,
  routes: Route[] = []
): void {
  apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    for (const [re, answer] of routes) if (re.test(path)) return answer(path, init);
    if (path.endsWith("/content/keys")) return keys;
    if (path.startsWith("/admin/moe/bench/runs?"))
      return { traceOn: true, runs: [], traceViewer: null };
    if (path === "/workspaces") return [];
    throw Object.assign(new Error(`unmocked ${path}`), { status: 404 });
  });
}

export const panel = () => screen.getByRole("tabpanel");
export const tab = (name: string) => screen.getByRole("tab", { name });

/** Renders the page and lets the keys read land. */
export async function renderPage(): Promise<void> {
  render(createElement(MoeBenchNextPage));
  await settle();
}

/** Lets pending fetches and their state updates land. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await act(async () => {});
}

export const PASSING: ContentTestResult[] = [
  { id: "size", ok: true, why: "331 of 2,000 characters" },
  { id: "no_secrets", ok: true, why: "No keys or passwords in the text" },
  { id: "anchors", ok: true, warn: true, why: 'No longer says "Code draws every slide"' },
];

/** A key row with its real metadata (group, where, range), live and default as given. */
export function row(
  key: string,
  o: { live?: unknown; def?: unknown; version?: number } = {}
): ContentKeyRow {
  const meta = contentKeyMeta(key);
  if (!meta) throw new Error(`no such key ${key}`);
  return {
    ...meta,
    slots: [],
    default: o.def ?? (meta.value === "number" ? (meta.min ?? 0) : "Default text."),
    live: o.live ?? null,
    liveHash: "h",
    liveVersion: o.version ?? 7,
    defaultDrift: false,
  };
}

export type Call = { method: string; path: string; body: unknown };

export function fakeContent(
  apiFetch: Mock,
  opts: {
    rows: ContentKeyRow[];
    canPublish?: boolean;
    storeOn?: boolean;
    versions?: VersionRow[];
    /** The tests a save stores (default: all pass). */
    tests?: (key: string) => ContentTestResult[];
    diff?: { key: string; a: unknown; b: unknown }[];
    /** The bench runs that read a key (GET …/runs?key=), for "Recent runs this key shaped". */
    keyRuns?: (key: string) => BenchRunListItem[];
  }
) {
  const state = {
    liveVersion: opts.rows[0]?.liveVersion ?? 7,
    rows: new Map(opts.rows.map((r) => [r.key, r])),
    calls: [] as Call[],
  };
  const keysResponse = (): ContentKeysResponse => ({
    liveVersion: state.liveVersion,
    storeOn: opts.storeOn ?? true,
    canPublish: opts.canPublish ?? true,
    keys: [...state.rows.values()].map((r) => ({ ...r, liveVersion: state.liveVersion })),
  });
  apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(init.body) as unknown) : undefined;
    state.calls.push({ method, path, body });
    const p = path.replace("/admin/moe/bench/content", "");
    if (method === "GET" && p === "/keys") return keysResponse();
    const draftKey = /^\/drafts\/(.+)$/.exec(p);
    if (method === "PUT" && draftKey) {
      const key = decodeURIComponent(draftKey[1]!);
      const r = state.rows.get(key) ?? row(key);
      const value = (body as { value?: unknown }).value ?? null;
      const draft = {
        value,
        baseVersion: state.liveVersion,
        baseHash: null,
        changedLive: false,
        tests: opts.tests?.(key) ?? PASSING,
        updatedAt: "2026-10-28T14:31:00.000Z",
      };
      state.rows.set(key, { ...r, draft });
      return { key, ...draft };
    }
    if (method === "DELETE" && draftKey) {
      const key = decodeURIComponent(draftKey[1]!);
      const r = state.rows.get(key);
      if (r) {
        const { draft: _d, ...rest } = r;
        state.rows.set(key, rest);
      }
      throw new SyntaxError("empty body");
    }
    if (method === "POST" && p === "/tests") return { passed: true, keys: [] };
    if (method === "POST" && p === "/publish") {
      const keys = (body as { keys?: string[] }).keys ?? [...state.rows.keys()];
      for (const k of keys) {
        const r = state.rows.get(k);
        if (r?.draft) {
          const { draft, ...rest } = r;
          state.rows.set(k, { ...rest, live: draft.value });
        }
      }
      state.liveVersion += 1;
      return { version: state.liveVersion };
    }
    if (method === "GET" && p.startsWith("/versions/diff"))
      return { a: 0, b: 0, keys: opts.diff ?? [] };
    if (method === "GET" && p.startsWith("/versions"))
      return { liveVersion: state.liveVersion, versions: opts.versions ?? [] };
    const rollback = /^\/versions\/(\d+)\/rollback$/.exec(p);
    if (method === "POST" && rollback) {
      state.liveVersion += 1;
      return { version: state.liveVersion, defaultDrift: [] };
    }
    if (method === "POST" && p === "/switches") {
      state.liveVersion += 1;
      return { version: state.liveVersion };
    }
    if (path.startsWith("/admin/moe/bench/runs?")) {
      const key = new URL(path, "http://x").searchParams.get("key");
      return { traceOn: true, runs: key ? (opts.keyRuns?.(key) ?? []) : [], traceViewer: null };
    }
    if (path === "/workspaces") return [];
    throw Object.assign(new Error(`unmocked ${method} ${path}`), { status: 404 });
  });
  return state;
}
