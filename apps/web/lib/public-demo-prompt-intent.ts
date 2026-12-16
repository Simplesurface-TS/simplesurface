const PUBLIC_DEMO_PROMPT_KEY = "simplesurface:public-demo-prompt-intent";
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Cap so the question never balloons a redirect or storage (landing brief addendum 1). */
export const PUBLIC_DEMO_PROMPT_MAX_CHARS = 2000;

export interface PublicDemoPromptIntent {
  prompt: string;
  createdAt: number;
  /** When true, Home auto-sends into a new workspace once (landing → sign-up path). */
  autoSend?: boolean;
}

export function writePublicDemoPromptIntent(
  prompt: string,
  options: { autoSend?: boolean } = {}
): void {
  if (typeof window === "undefined") return;
  const trimmed = prompt.trim().slice(0, PUBLIC_DEMO_PROMPT_MAX_CHARS);
  if (!trimmed) return;
  try {
    window.sessionStorage.setItem(
      PUBLIC_DEMO_PROMPT_KEY,
      JSON.stringify({
        prompt: trimmed,
        createdAt: Date.now(),
        ...(options.autoSend ? { autoSend: true } : {}),
      } satisfies PublicDemoPromptIntent)
    );
  } catch {
    // Storage blocked: the question will not survive the redirect.
  }
}

export function consumePublicDemoPromptIntent(
  maxAgeMs = DEFAULT_MAX_AGE_MS
): PublicDemoPromptIntent | null {
  if (typeof window === "undefined") return null;
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(PUBLIC_DEMO_PROMPT_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(PUBLIC_DEMO_PROMPT_KEY);
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<PublicDemoPromptIntent>;
    if (typeof parsed.prompt !== "string" || typeof parsed.createdAt !== "number") return null;
    const prompt = parsed.prompt.trim().slice(0, PUBLIC_DEMO_PROMPT_MAX_CHARS);
    if (!prompt) return null;
    if (Date.now() - parsed.createdAt > maxAgeMs) return null;
    return {
      prompt,
      createdAt: parsed.createdAt,
      ...(parsed.autoSend === true ? { autoSend: true } : {}),
    };
  } catch {
    return null;
  }
}
