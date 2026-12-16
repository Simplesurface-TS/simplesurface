import { z } from "zod";

/**
 * Lowercase identifier used for persona and tool names. Accepts both
 * kebab-case (`web-search`) and snake_case (`web_search`) so Anthropic
 * tool names surfaced via Claude's API — which are snake_case by
 * convention and whose exact strings are embedded in SSE envelope
 * schemas and the frontend `switch` on `toolCallEvent.name` — can live
 * in the registry alongside the Sprint-2 kebab-style personas/tools.
 * Must still start with a letter and use only lowercase letters,
 * digits, dashes, and underscores.
 */
const lowerIdent = z
  .string()
  .min(1)
  .regex(
    /^[a-z][a-z0-9_-]*$/,
    "must be lowercase, start with a letter, and contain only letters, digits, dashes, or underscores"
  );

/**
 * Zod schema for the YAML frontmatter atop every persona .md file.
 *
 * Strict: unknown keys are rejected. A typo like `allowed_org` would
 * otherwise silently evaluate to an empty list and grant no access —
 * the kind of bug that's invisible until a persona mysteriously stops
 * appearing for a tenant.
 */
export const personaFrontmatterSchema = z
  .object({
    name: lowerIdent,
    description: z.string().min(1),
    trigger_keywords: z.array(z.string()).optional().default([]),
    allowed_tools: z.array(lowerIdent),
    allowed_orgs: z.union([z.literal("*"), z.array(z.string().min(1)).min(1)]),
  })
  .strict();

export type PersonaFrontmatter = z.infer<typeof personaFrontmatterSchema>;

/**
 * Shape a tool module must export (via default export) for the
 * loader to accept it.
 *
 * The `schema` and `execute` fields are validated as "present + right
 * type" here; we don't introspect schema or call execute() at load
 * time. That's the runtime contract between Moe and the tool.
 */
export const toolManifestSchema = z
  .object({
    name: lowerIdent,
    description: z.string().min(1),
    schema: z.custom<z.ZodTypeAny>(
      (val) =>
        !!val &&
        typeof val === "object" &&
        typeof (val as { parse?: unknown }).parse === "function",
      { message: "schema must be a Zod schema instance" }
    ),
    execute: z.function(),
    metadata: z
      .object({
        requires_network: z.boolean(),
        idempotent: z.boolean(),
      })
      .strict(),
  })
  .passthrough();
