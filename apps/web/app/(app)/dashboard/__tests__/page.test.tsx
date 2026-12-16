// @vitest-environment jsdom

/**
 * Home v3 (the signed-in front door): greeting, the box with attachments,
 * the engine's chips (CEO, 22 Oct: no Recent chips; a chip about a recent
 * workspace opens it with Moe's box filled), the workspace-match line, and
 * the send that always creates a new workspace.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type * as SimplesurfaceUi from "@simplesurface/ui";

type Ws = { id: string; name: string; updatedAt: string };

const {
  mockAuthState,
  mockUserState,
  mockOrgState,
  mockOrgListState,
  apiFetchImpl,
  apiUploadFileImpl,
  routerPush,
  routerReplace,
  store,
} = vi.hoisted(() => ({
  mockAuthState: { isLoaded: true, isSignedIn: true },
  mockUserState: {
    user: { firstName: "Joshua" as string | null } as { firstName: string | null; id?: string },
  },
  mockOrgState: { isLoaded: true, organization: { id: "org_existing" } as { id: string } | null },
  mockOrgListState: {
    isLoaded: true,
    setActive: vi.fn() as ReturnType<typeof vi.fn> | undefined,
  },
  apiFetchImpl: vi.fn(),
  apiUploadFileImpl: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  store: {
    state: {
      workspaces: [] as Ws[],
      workspacesStatus: "ok" as "idle" | "loading" | "ok" | "error",
      invalidateWorkspaces: vi.fn(),
      loadWorkspaces: vi.fn(),
    },
  },
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => mockAuthState,
  useUser: () => mockUserState,
  useOrganization: () => mockOrgState,
  useOrganizationList: () => mockOrgListState,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush, replace: routerReplace, back: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/api", () => ({
  ApiUnreachableError: class ApiUnreachableError extends Error {},
  apiFetch: (path: string, init?: RequestInit) => apiFetchImpl(path, init),
  apiUploadFile: (workspaceId: string, file: File) => apiUploadFileImpl(workspaceId, file),
}));

vi.mock("@/lib/commands-store", () => {
  const useCommandsStore = (sel: (s: typeof store.state) => unknown) => sel(store.state);
  useCommandsStore.getState = () => store.state;
  return { useCommandsStore };
});

vi.mock("@simplesurface/ui", async () => {
  const actual = await vi.importActual<typeof SimplesurfaceUi>("@simplesurface/ui");
  return { ...actual, toast: vi.fn() };
});

import DashboardPage from "../page";
import { PICK_GUARD_MS } from "@/components/home/home-chips";
import { forgetSuggestionRequests } from "@/lib/home/suggestions";
import { HOME_COPY, PROMPT_SETS } from "@/lib/home/home-copy";
import {
  consumeWorkspaceLaunchIntent,
  peekWorkspaceLaunchIntent,
} from "@/lib/workspace-launch-intent";
import { readHomeDraft, writeHomeDraft, writeHomeNotice } from "@/lib/home/home-draft";
import { WORKSPACE_OPEN_COPY } from "@/lib/workspace-open";
import { PERSONAL_ORG_RETRY } from "@/lib/personal-org";

beforeEach(() => {
  forgetSuggestionRequests();
  apiFetchImpl.mockReset();
  apiFetchImpl.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/workspaces" && init?.method === "POST") return { id: "ws-new", name: "x" };
    throw new Error(`Unexpected apiFetch path in test: ${path}`);
  });
  apiUploadFileImpl.mockReset();
  routerPush.mockReset();
  sessionStorage.clear();
  localStorage.clear();
  store.state.workspaces = [];
  store.state.workspacesStatus = "ok";
  store.state.invalidateWorkspaces = vi.fn();
  store.state.loadWorkspaces = vi.fn();
  sessionStorage.clear();
  mockOrgState.organization = { id: "org_existing" };
  mockUserState.user = { firstName: "Joshua" };
  mockOrgListState.isLoaded = true;
  mockOrgListState.setActive = vi.fn();
  PERSONAL_ORG_RETRY.delaysMs = [0, 0];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const workspacePosts = () =>
  apiFetchImpl.mock.calls.filter(([p, i]) => p === "/workspaces" && i?.method === "POST");

const MODEL_CHIPS = [
  {
    kind: "explore",
    text: "Who ships reefer cargo from Kochi?",
    fill: "Who ships reefer cargo from Kochi, and how much?",
  },
  { kind: "slides", text: "Kerala ports, 2026", fill: "Slides on Kerala's ports in 2026." },
  {
    kind: "document",
    text: "A cold-chain brief",
    fill: "A cold-chain brief for an operator in Kerala.",
  },
];
const NEXT_CHIPS = [
  {
    kind: "compare",
    text: "Two ports, side by side",
    fill: "Compare Kochi and Chennai side by side.",
  },
  { kind: "sources", text: "Find port data", fill: "Find sources for port volumes since 2022." },
  {
    kind: "spreadsheet",
    text: "Port volumes, monthly",
    fill: "A spreadsheet of port volumes, monthly.",
  },
];

describe("Home v3 round 2 — the prompt chips come from Moe's suggestion engine", () => {
  function engineAnswers(source: "model" | "fixed") {
    apiFetchImpl.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/moe/suggestions?where=home")
        return source === "model"
          ? { chips: MODEL_CHIPS, source: "model" }
          : { chips: [], source: "fixed", reason: "first_visit" };
      if (path === "/moe/suggestions/refresh" && init?.method === "POST")
        return { chips: NEXT_CHIPS, source: "model" };
      if (path === "/workspaces" && init?.method === "POST") return { id: "ws-new", name: "x" };
      throw new Error(`Unexpected apiFetch path in test: ${path}`);
    });
  }

  it("asks for Home's chips and shows the engine's, a chip still only fills the box", async () => {
    engineAnswers("model");
    render(<DashboardPage />);
    const chips = await screen.findAllByTestId("home-prompt-chip");
    expect(chips.map((c) => c.textContent)).toEqual(
      MODEL_CHIPS.map((c) => expect.stringContaining(c.text))
    );
    expect(apiFetchImpl).toHaveBeenCalledWith("/moe/suggestions?where=home", undefined);
    // The chips just replaced the placeholders under the cursor: a click inside the guard window is ignored.
    await new Promise((r) => setTimeout(r, PICK_GUARD_MS + 20));
    fireEvent.click(chips[1]!);
    expect((screen.getByTestId("home-input") as HTMLTextAreaElement).value).toBe(
      MODEL_CHIPS[1]!.fill
    );
    expect(workspacePosts()).toHaveLength(0);
  });

  it("CEO 22 Oct: no Recent chips; all three are the engine's, even with recent workspaces", async () => {
    engineAnswers("model");
    store.state.workspaces = [
      { id: "w1", name: "Cold-chain logistics India", updatedAt: "2026-10-20T00:00:00Z" },
      { id: "w2", name: "UK heat pump installers", updatedAt: "2026-10-19T00:00:00Z" },
    ];
    render(<DashboardPage />);
    await waitFor(() => expect(screen.getAllByTestId("home-prompt-chip")).toHaveLength(3));
    expect(screen.queryAllByTestId("home-state-chip")).toHaveLength(0);
  });

  it("a chip about a recent workspace opens it with Moe's box filled, and sends nothing", async () => {
    const opens = {
      kind: "continue",
      text: "Continue research on Kerala cold chain",
      fill: "Continue the Kerala cold-chain research with 2026 reefer capacity at Kochi.",
      workspaceId: "w1",
    };
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path === "/moe/suggestions?where=home")
        return { chips: [opens, ...MODEL_CHIPS.slice(1)], source: "model" };
      throw new Error(`Unexpected apiFetch path in test: ${path}`);
    });
    store.state.workspaces = [
      { id: "w1", name: "Kerala cold chain", updatedAt: "2026-10-20T00:00:00Z" },
    ];
    render(<DashboardPage />);
    fireEvent.change(screen.getByTestId("home-input"), { target: { value: "Typed on Home" } });
    const chips = await screen.findAllByTestId("home-prompt-chip");
    expect(chips[0]!.textContent).toBe(opens.text);
    await new Promise((r) => setTimeout(r, PICK_GUARD_MS + 20));
    fireEvent.click(chips[0]!);
    expect(routerPush).toHaveBeenCalledWith("/workspace/w1");
    expect(peekWorkspaceLaunchIntent("w1")).toEqual({ kind: "moe-prefill", prompt: opens.fill });
    // Home's box keeps what was typed; nothing is sent and no workspace is made.
    expect((screen.getByTestId("home-input") as HTMLTextAreaElement).value).toBe("Typed on Home");
    expect(workspacePosts()).toHaveLength(0);
  });

  describe("review L6: workspace chips", () => {
    const opens = {
      kind: "continue",
      text: "Continue research on Kerala cold chain",
      fill: "Continue the Kerala cold-chain research.",
      workspaceId: "w1",
    };
    const engine = () =>
      apiFetchImpl.mockImplementation(async (path: string) => {
        if (path === "/moe/suggestions?where=home")
          return { chips: [opens, ...MODEL_CHIPS.slice(1)], source: "model" };
        throw new Error(`Unexpected apiFetch path in test: ${path}`);
      });

    it("wait, disabled, until the workspace list is in", async () => {
      engine();
      store.state.workspacesStatus = "loading";
      render(<DashboardPage />);
      const chips = await screen.findAllByTestId("home-prompt-chip");
      await new Promise((r) => setTimeout(r, PICK_GUARD_MS + 20));
      expect((chips[0] as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(chips[0]!);
      expect(routerPush).not.toHaveBeenCalled();
      expect(peekWorkspaceLaunchIntent("w1")).toBeNull();
    });

    it("storage that refuses the message still opens the workspace, without it", async () => {
      engine();
      store.state.workspaces = [
        { id: "w1", name: "Kerala cold chain", updatedAt: "2026-10-20T00:00:00Z" },
      ];
      render(<DashboardPage />);
      const chips = await screen.findAllByTestId("home-prompt-chip");
      await new Promise((r) => setTimeout(r, PICK_GUARD_MS + 20));
      const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
      try {
        fireEvent.click(chips[0]!);
      } finally {
        setItem.mockRestore();
      }
      expect(routerPush).toHaveBeenCalledWith("/workspace/w1");
      expect(peekWorkspaceLaunchIntent("w1")).toBeNull();
    });

    it("a chip's message left waiting (Back during the load) is cleared when Home opens again", () => {
      sessionStorage.setItem(
        "simplesurface:workspace-launch-intent:w1",
        JSON.stringify({ kind: "moe-prefill", prompt: "Old message" })
      );
      sessionStorage.setItem(
        "simplesurface:workspace-launch-intent:w2",
        JSON.stringify({ kind: "new-workspace" })
      );
      render(<DashboardPage />);
      expect(peekWorkspaceLaunchIntent("w1")).toBeNull();
      expect(peekWorkspaceLaunchIntent("w2")).toEqual({ kind: "new-workspace" });
    });
  });

  it("a chip about a workspace no longer in the list never shows; the set is topped up to three", async () => {
    const chip = (id: string, text: string) => ({
      kind: "continue",
      text,
      fill: `${text}, please.`,
      workspaceId: id,
    });
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path === "/moe/suggestions?where=home")
        return {
          chips: [
            chip("w1", "Continue research on Kerala ports"),
            chip("w9", "Continue research on deleted work"),
            MODEL_CHIPS[0],
          ],
          source: "model",
        };
      throw new Error(`Unexpected apiFetch path in test: ${path}`);
    });
    store.state.workspaces = [
      { id: "w1", name: "Kerala ports", updatedAt: "2026-10-20T00:00:00Z" },
    ];
    render(<DashboardPage />);
    await waitFor(() =>
      expect(screen.getAllByTestId("home-prompt-chip")[0]!.textContent).toBe(
        "Continue research on Kerala ports"
      )
    );
    const texts = screen.getAllByTestId("home-prompt-chip").map((c) => c.textContent ?? "");
    expect(texts).toHaveLength(3);
    expect(texts.some((t) => t.includes("deleted work"))).toBe(false);
  });

  it("latency: the last set this browser saw shows at once (no placeholders) while the GET runs", async () => {
    mockUserState.user = { firstName: "Joshua", id: "user_1" };
    let answer: (v: unknown) => void = () => {};
    apiFetchImpl.mockImplementation((path: string) =>
      path === "/moe/suggestions?where=home"
        ? new Promise((r) => (answer = r))
        : Promise.reject(new Error(path))
    );
    const first = render(<DashboardPage />);
    await act(async () => {
      answer({ chips: MODEL_CHIPS, source: "model" });
    });
    await screen.findAllByTestId("home-prompt-chip");
    first.unmount();
    forgetSuggestionRequests();
    render(<DashboardPage />);
    expect(screen.queryAllByTestId("home-prompt-chip-placeholder")).toHaveLength(0);
    expect(screen.getAllByTestId("home-prompt-chip")[0]!.textContent).toContain(
      MODEL_CHIPS[0]!.text
    );
    await act(async () => {
      answer({ chips: NEXT_CHIPS, source: "model" });
    });
    expect(screen.getAllByTestId("home-prompt-chip")[0]!.textContent).toContain(
      NEXT_CHIPS[0]!.text
    );
  });

  it("refresh asks the engine with the chips that were shown", async () => {
    engineAnswers("model");
    store.state.workspaces = [
      { id: "w1", name: "Cold-chain logistics India", updatedAt: "2026-10-20T00:00:00Z" },
    ];
    render(<DashboardPage />);
    await screen.findAllByTestId("home-prompt-chip");
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.morePrompts }));
    await waitFor(() =>
      expect(screen.getAllByTestId("home-prompt-chip")[0]!.textContent).toContain(
        NEXT_CHIPS[0]!.text
      )
    );
    const [, init] = apiFetchImpl.mock.calls.find(([p]) => p === "/moe/suggestions/refresh")!;
    expect(JSON.parse(init.body)).toEqual({
      where: "home",
      shown: MODEL_CHIPS.map((c) => c.text),
    });
  });

  it("'fixed' means today's prompt sets, rotating on refresh without asking the engine again", async () => {
    engineAnswers("fixed");
    render(<DashboardPage />);
    const chips = await screen.findAllByTestId("home-prompt-chip");
    expect(chips[0]!.textContent).toContain(PROMPT_SETS[0]![0]!.text);
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.morePrompts }));
    expect(screen.getAllByTestId("home-prompt-chip")[0]!.textContent).toContain(
      PROMPT_SETS[1]![0]!.text
    );
    expect(apiFetchImpl.mock.calls.some(([p]) => p === "/moe/suggestions/refresh")).toBe(false);
  });

  it("shows placeholder chips until the engine's first answer, so a fixed set never shows and then swaps", async () => {
    let answer: (v: unknown) => void = () => {};
    apiFetchImpl.mockImplementation((path: string) =>
      path === "/moe/suggestions?where=home"
        ? new Promise((r) => (answer = r))
        : Promise.reject(new Error(path))
    );
    render(<DashboardPage />);
    expect(screen.getAllByTestId("home-prompt-chip-placeholder")).toHaveLength(3);
    expect(screen.queryAllByTestId("home-prompt-chip")).toHaveLength(0);
    await act(async () => {
      answer({ chips: MODEL_CHIPS, source: "model" });
    });
    expect(screen.queryAllByTestId("home-prompt-chip-placeholder")).toHaveLength(0);
    expect((await screen.findAllByTestId("home-prompt-chip"))[0]!.textContent).toContain(
      MODEL_CHIPS[0]!.text
    );
  });

  it("waits for the analyst's org before asking", () => {
    mockOrgState.organization = null;
    render(<DashboardPage />);
    expect(apiFetchImpl.mock.calls.some(([p]) => String(p).startsWith("/moe/suggestions"))).toBe(
      false
    );
  });
});

describe("Home v3", () => {
  it("shows Ask Moe with the octopus and the box, which points at the prompts; no workspace tabs", () => {
    render(<DashboardPage />);
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Ask Moe");
    // The octopus is decoration beside the words: it adds nothing to the heading's (or the box's) name.
    expect(heading.querySelector("[aria-hidden] svg")).not.toBeNull();
    const box = screen.getByRole("textbox", { name: "Ask Moe" });
    expect(box.getAttribute("placeholder")).toBe(HOME_COPY.placeholder);
    expect(HOME_COPY.placeholder).toMatch(/prompt below/);
    expect(HOME_COPY.placeholder).toMatch(/EV charging market in India/);
    expect(screen.getByRole("button", { name: HOME_COPY.sendLabel })).toBeDefined();
    expect(screen.getByRole("button", { name: HOME_COPY.attachLabel })).toBeDefined();
    expect(screen.queryByText("Workspace Templates")).toBeNull();
    expect(screen.queryByText("My workspaces")).toBeNull();
  });

  it("refreshes a settled workspace list on arrival", () => {
    render(<DashboardPage />);
    expect(store.state.invalidateWorkspaces).toHaveBeenCalledTimes(1);
    expect(store.state.loadWorkspaces).not.toHaveBeenCalled();
  });

  it("walk P7: on a first load it joins the header's fetch instead of starting a second one", () => {
    store.state.workspacesStatus = "loading";
    render(<DashboardPage />);
    expect(store.state.invalidateWorkspaces).not.toHaveBeenCalled();
    expect(store.state.loadWorkspaces).toHaveBeenCalledTimes(1);
  });

  it("walk P10: what was typed comes back after following a link away and pressing Back", () => {
    const first = render(<DashboardPage />);
    fireEvent.change(screen.getByTestId("home-input"), {
      target: { value: "Heat pumps in Wales" },
    });
    first.unmount();
    render(<DashboardPage />);
    expect((screen.getByTestId("home-input") as HTMLTextAreaElement).value).toBe(
      "Heat pumps in Wales"
    );
  });

  it("walk P1/C1: the cap note names what was left out, and clears when a pill is removed", () => {
    const { container } = render(<DashboardPage />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const six = ["a", "b", "c", "d", "e", "f"].map((n) => new File(["x"], `${n}.txt`));
    fireEvent.change(input, { target: { files: six } });
    expect(screen.getByRole("status").textContent).toBe(
      "f.txt wasn't added: you can attach at most 5 files."
    );
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.removeAttachment("a.txt") }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("first visit: three fresh prompt chips, no state chips; a chip fills the box and sends nothing", async () => {
    render(<DashboardPage />);
    const chips = await screen.findAllByTestId("home-prompt-chip");
    expect(chips).toHaveLength(3);
    expect(screen.queryAllByTestId("home-state-chip")).toHaveLength(0);
    fireEvent.click(chips[0]!);
    expect((screen.getByTestId("home-input") as HTMLTextAreaElement).value).toBe(
      PROMPT_SETS[0]![0]!.fill
    );
    expect(workspacePosts()).toHaveLength(0);
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("returning, with the engine on fixed: three prompt chips and no Recent chips", async () => {
    store.state.workspaces = [
      { id: "w1", name: "Cold-chain logistics India", updatedAt: "2026-10-20T00:00:00Z" },
    ];
    render(<DashboardPage />);
    expect(await screen.findAllByTestId("home-prompt-chip")).toHaveLength(3);
    expect(screen.queryAllByTestId("home-state-chip")).toHaveLength(0);
  });

  it("does not wait for the workspace list: the chips no longer depend on it", () => {
    store.state.workspacesStatus = "loading";
    render(<DashboardPage />);
    expect(screen.getByTestId("home-chips")).toBeDefined();
  });

  it("'More prompts' shows the next set", async () => {
    render(<DashboardPage />);
    await screen.findAllByTestId("home-prompt-chip");
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.morePrompts }));
    expect(screen.getAllByTestId("home-prompt-chip")[0]!.textContent).toContain(
      PROMPT_SETS[1]![0]!.text
    );
  });

  it("shows the quiet match line when the text shares two words with a workspace name", () => {
    vi.useFakeTimers();
    store.state.workspaces = [
      { id: "heat", name: "UK heat pump installers", updatedAt: "2026-10-20T00:00:00Z" },
    ];
    render(<DashboardPage />);
    fireEvent.change(screen.getByTestId("home-input"), {
      target: { value: "How are installers pricing heat pumps?" },
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    const line = screen.getByTestId("home-match");
    expect(line.textContent).toContain(HOME_COPY.matchLead);
    expect(line.querySelector("a")!.getAttribute("href")).toBe("/workspace/heat");
  });

  it("send creates a new workspace and opens Moe there with the message", async () => {
    render(<DashboardPage />);
    fireEvent.change(screen.getByTestId("home-input"), {
      target: { value: "What is driving coffee prices this year?" },
    });
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.sendLabel }));
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/workspace/ws-new"));
    expect(apiFetchImpl).toHaveBeenCalledWith(
      "/workspaces",
      expect.objectContaining({ method: "POST" })
    );
    expect(consumeWorkspaceLaunchIntent("ws-new")).toMatchObject({
      kind: "moe-auto-run",
      prompt: "What is driving coffee prices this year?",
    });
  });

  it("send with an existing-workspace match still creates a new workspace", async () => {
    store.state.workspaces = [
      { id: "heat", name: "UK heat pump installers", updatedAt: "2026-10-20T00:00:00Z" },
    ];
    render(<DashboardPage />);
    fireEvent.change(screen.getByTestId("home-input"), {
      target: { value: "UK heat pump installers again" },
    });
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.sendLabel }));
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/workspace/ws-new"));
  });

  it("attachments show as removable pills and upload into the new workspace", async () => {
    apiUploadFileImpl.mockResolvedValue({ id: "d1", title: "terms", format: "pdf" });
    const { container } = render(<DashboardPage />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const f = new File(["x"], "terms.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [f] } });
    expect(screen.getByText("terms.pdf")).toBeDefined();
    expect(
      screen.getByRole("button", { name: HOME_COPY.removeAttachment("terms.pdf") })
    ).toBeDefined();
    fireEvent.change(screen.getByTestId("home-input"), { target: { value: "Summarise this" } });
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.sendLabel }));
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/workspace/ws-new"));
    expect(apiUploadFileImpl).toHaveBeenCalledWith("ws-new", f);
  });

  it("a dropped file Moe can't take is named in plain words and never joins the box", () => {
    render(<DashboardPage />);
    const zip = new File(["x"], "archive.zip");
    fireEvent.drop(screen.getByTestId("home-box"), {
      dataTransfer: { files: [zip], types: ["Files"] },
    });
    expect(screen.getByRole("status").textContent).toContain(
      "archive.zip isn't a file Moe can read"
    );
    expect(screen.queryByText("archive.zip")).toBeNull();
  });

  it("a pasted file over 30 MB is refused with its name", () => {
    render(<DashboardPage />);
    const big = new File(["x"], "budget.xlsx");
    Object.defineProperty(big, "size", { value: 60 * 1024 * 1024 });
    fireEvent.paste(screen.getByTestId("home-input"), { clipboardData: { files: [big] } });
    expect(screen.getByRole("status").textContent).toBe(
      "budget.xlsx is 60 MB. Files can be up to 30 MB."
    );
  });

  it("lost-send fix: after a send the box and this tab's storage keep the question until the workspace takes it", async () => {
    render(<DashboardPage />);
    fireEvent.change(screen.getByTestId("home-input"), { target: { value: "What is 2 + 2?" } });
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.sendLabel }));
    await waitFor(() => expect(routerPush).toHaveBeenCalledWith("/workspace/ws-new"));
    expect((screen.getByTestId("home-input") as HTMLTextAreaElement).value).toBe("What is 2 + 2?");
    expect(readHomeDraft()).toBe("What is 2 + 2?");
    // Still busy: a second press can't make a second workspace while the workspace page loads.
    expect(
      (screen.getByRole("button", { name: HOME_COPY.sendLabel }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("lost-send fix: landing back from a workspace that couldn't open shows the question and a plain line", () => {
    writeHomeDraft("What is 2 + 2?");
    writeHomeNotice(WORKSPACE_OPEN_COPY.questionBack);
    render(<DashboardPage />);
    expect((screen.getByTestId("home-input") as HTMLTextAreaElement).value).toBe("What is 2 + 2?");
    expect(screen.getByTestId("home-hint").textContent).toBe(WORKSPACE_OPEN_COPY.questionBack);
  });

  it("lost-send fix: a create that fails keeps the text in the box with a plain line", async () => {
    apiFetchImpl.mockImplementation(async () => {
      throw new Error("Couldn't create the workspace. Try again.");
    });
    render(<DashboardPage />);
    fireEvent.change(screen.getByTestId("home-input"), { target: { value: "Coffee prices" } });
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.sendLabel }));
    await waitFor(() => expect(screen.getByTestId("home-hint")).toBeDefined());
    expect((screen.getByTestId("home-input") as HTMLTextAreaElement).value).toBe("Coffee prices");
    expect(routerPush).not.toHaveBeenCalled();
    expect(
      (screen.getByRole("button", { name: HOME_COPY.sendLabel }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("walk F3: a slow open says it is still opening, keeps the send armed, and Cancel gives the question back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<DashboardPage />);
    fireEvent.change(screen.getByTestId("home-input"), { target: { value: "Coffee prices" } });
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.sendLabel }));
    await waitFor(() => expect(routerPush).toHaveBeenCalledTimes(1));
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    const line = screen.getByTestId("home-still-opening");
    expect(line.textContent).toContain(HOME_COPY.stillOpening);
    // Not given up: the question still goes to Moe when the workspace page arrives.
    expect(peekWorkspaceLaunchIntent("ws-new")).toMatchObject({ prompt: "Coffee prices" });
    expect(
      (screen.getByRole("button", { name: HOME_COPY.sendLabel }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.cancelOpen }));
    expect(peekWorkspaceLaunchIntent("ws-new")).toBeNull();
    expect(routerReplace).toHaveBeenCalledWith("/dashboard");
    expect(screen.getByTestId("home-hint").textContent).toBe(HOME_COPY.openCancelled);
    expect((screen.getByTestId("home-input") as HTMLTextAreaElement).value).toBe("Coffee prices");
    expect(
      (screen.getByRole("button", { name: HOME_COPY.sendLabel }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("a double send creates one workspace", async () => {
    render(<DashboardPage />);
    fireEvent.change(screen.getByTestId("home-input"), { target: { value: "Coffee prices" } });
    const send = screen.getByRole("button", { name: HOME_COPY.sendLabel });
    fireEvent.click(send);
    fireEvent.keyDown(screen.getByTestId("home-input"), { key: "Enter", ctrlKey: true });
    fireEvent.submit(send.closest("form")!);
    await waitFor(() => expect(routerPush).toHaveBeenCalledTimes(1));
    expect(
      apiFetchImpl.mock.calls.filter(([p, i]) => p === "/workspaces" && i?.method === "POST")
    ).toHaveLength(1);
  });

  it("an empty send asks for a line and creates nothing", () => {
    render(<DashboardPage />);
    fireEvent.click(screen.getByRole("button", { name: HOME_COPY.sendLabel }));
    expect(screen.getByRole("status").textContent).toBe(HOME_COPY.emptyHint);
    expect(workspacePosts()).toHaveLength(0);
  });

  it("a chip never throws away what was typed: it goes on a new line after it (review N-11)", async () => {
    render(<DashboardPage />);
    const chips = await screen.findAllByTestId("home-prompt-chip");
    fireEvent.change(screen.getByTestId("home-input"), {
      target: { value: "For a board in Pune." },
    });
    fireEvent.click(chips[0]!);
    expect((screen.getByTestId("home-input") as HTMLTextAreaElement).value).toBe(
      "For a board in Pune.\n" + PROMPT_SETS[0]![0]!.fill
    );
  });
});

// Staging #910 (launch A-N5, review S3), kept through the Home v3 merge: the solo analyst's org is made on the
// server, marked personal at the source, then made active; failures retry a few times, then one plain line.
describe("Home org bootstrap", () => {
  function mockPersonalOrg({
    orgResponse = { orgId: "org_new", name: "Joshua's workspace", created: true },
    orgError,
  }: { orgResponse?: Record<string, unknown>; orgError?: Error } = {}) {
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path === "/user/personal-org") {
        if (orgError) throw orgError;
        return orgResponse;
      }
      throw new Error(`Unexpected apiFetch path in test: ${path}`);
    });
  }
  const personalOrgCalls = () =>
    apiFetchImpl.mock.calls.filter(([path]) => path === "/user/personal-org");

  it("asks the API for a personal org when the user lands without one, then makes it active", async () => {
    mockOrgState.organization = null;
    const setActiveMock = vi.fn().mockResolvedValue(undefined);
    mockOrgListState.setActive = setActiveMock;
    mockPersonalOrg();
    render(<DashboardPage />);
    await waitFor(() => expect(personalOrgCalls()).toHaveLength(1));
    const [, init] = personalOrgCalls()[0] as [string, RequestInit];
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ name: "Joshua's workspace" });
    await waitFor(() => expect(setActiveMock).toHaveBeenCalledWith({ organization: "org_new" }));
  });

  it("falls back to a generic org name when firstName is null", async () => {
    mockUserState.user = { firstName: null };
    mockOrgState.organization = null;
    mockOrgListState.setActive = vi.fn().mockResolvedValue(undefined);
    mockPersonalOrg();
    render(<DashboardPage />);
    await waitFor(() => expect(personalOrgCalls()).toHaveLength(1));
    const [, init] = personalOrgCalls()[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ name: "My workspace" });
  });

  it("does NOT bootstrap when the user already has an active org", async () => {
    const setActiveMock = vi.fn();
    mockOrgListState.setActive = setActiveMock;
    render(<DashboardPage />);
    await new Promise((r) => setTimeout(r, 20));
    expect(personalOrgCalls()).toHaveLength(0);
    expect(setActiveMock).not.toHaveBeenCalled();
  });

  it("a failure shows one plain line, never the server's code", async () => {
    mockOrgState.organization = null;
    mockPersonalOrg({ orgError: new Error("personal_org_failed") });
    render(<DashboardPage />);
    await screen.findByText("Something went wrong on our side. Please try again.");
    expect(screen.queryByText(/personal_org_failed/)).toBeNull();
    expect(mockOrgListState.setActive).not.toHaveBeenCalled();
  });

  it("retries a bounded number of times, then waits for Try again (no loop)", async () => {
    mockOrgState.organization = null;
    mockPersonalOrg({ orgError: new Error("personal_org_failed") });
    render(<DashboardPage />);
    await screen.findByRole("button", { name: "Try again" });
    expect(personalOrgCalls()).toHaveLength(PERSONAL_ORG_RETRY.delaysMs.length + 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(personalOrgCalls()).toHaveLength(PERSONAL_ORG_RETRY.delaysMs.length + 1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(personalOrgCalls()).toHaveLength(2 * (PERSONAL_ORG_RETRY.delaysMs.length + 1))
    );
  });

  it("a Clerk setActive failure shows the plain line, never Clerk's own text", async () => {
    mockOrgState.organization = null;
    mockOrgListState.setActive = vi
      .fn()
      .mockRejectedValue(new Error("Clerk: Organization membership not found (code 4xx)"));
    mockPersonalOrg();
    render(<DashboardPage />);
    await screen.findByText("Something went wrong on our side. Please try again.");
    expect(screen.queryByText(/Clerk:/)).toBeNull();
  });
});
