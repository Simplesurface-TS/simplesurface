# Architecture (current)

**As of 2026-09-02.** If a sprint note disagrees with this file, this file wins. Change the product here with an ADR.

## Product

Blitz is a multi-tenant analyst workspace. Moe is the steering wheel (chat + tools). The **canvas** is the source of truth for artifacts Moe (or the analyst) keeps. Chat must not be a second copy of canvas state. Documents (PDF, Office) live in the doc panel.

Public beta; treat tenancy, credits, and tool validation as production even while usage is zero.

## Runtime

```
Browser (apps/web)
  → Fastify (apps/api)  auth: Clerk
       → PostgreSQL + pgvector (RLS on tenant data)
       → Redis (rate limit, SSE resume, simple.data cache)
       → model providers / search / Firecrawl / OnlyOffice / GCS / Document AI
```

Local equivalent of this Cloud Agent VM: `docker compose up -d` then `pnpm dev` → `localhost:3000` (web) and `localhost:8080` (API). On Cursor Cloud, those same ports are the **VM’s** localhost, not the CEO’s laptop.

## Moe

- HTTP entry: `apps/api/src/routes/moe/`. Loop lives in `orchestrator.ts` (`registerOrchestratorRoute`). Do not rename or move that file; extract internals behind it if it must shrink.
- Tools on disk: `apps/api/src/registry-tools/` (loaded by `@simplesurface/registry`). Shared Zod wire shapes: `packages/shared/src/moe-tools.ts` plus per-tool modules. Canvas writes go through tools (ADR-0001), typically `spawn_canvas_block`, not prose tables.
- Default persona: `apps/api/src/personas/moe-analyst.md`. User-authored **agents** (`agents` table) can replace the default persona in a conversation. The Moe Studio **Experts** table was dropped (migration 0059); do not revive it without a new ADR.
- Provenance: web results numbered `s1`, `s2`, … in-session; `cite` / mint-source tools attach those IDs.
- Loop control, cost caps, untrusted-content wrapping, evals: ADR-0004. Langfuse and OTEL are wired; they are not “future work.”
- Plan / scoping stages, SSE, and Redis-backed resume sit beside the loop (`scoping-*`, `resume.ts`, `sse-event-store`).

## Canvas and documents

- Blocks: versioned JSON, **migrate on read** (ADR-0003). Types in `packages/shared/src/types/canvas.ts`.
- Client store: `apps/web/lib/canvas-store.ts` (Zustand) + React Flow in `components/workspace/canvas-area.tsx`.
- Ask-Moe-from-block context contract: ADR-0009, `packages/shared/src/types/block-context.ts` (client-side prefill; server still uses `read_block`).
- Documents: unified `documents` model (not a separate files table). In-app Office = OnlyOffice iframe, not Plate/Univer.

## Authz and money

- App role (`users.role`: member | admin) vs workspace role (`workspace_members`: owner | editor | viewer). Workspace routes call `requireWorkspaceAccess` inside `withRLS` (ADR-0005). Missing membership → 404, not 403.
- Runtime DB role has no `BYPASSRLS`. Migrator role does. See `docs/setup.md`.
- Credits / Razorpay / org pools live under `apps/api/src/lib/credits/` and `routes/payments/`. Metering must stay event-driven off real provider cost.

## simple.data

Public indicators (World Bank, FRED) via the API only. Identity is `provider_id:dataset_id:indicator_code`. Package: `packages/simple-data`. Detail: `docs/SIMPLE_DATA_ARCHITECTURE.md`.

## Packages vs apps

| Path                   | Role                                                |
| ---------------------- | --------------------------------------------------- |
| `apps/web`             | UI, Zustand, Clerk                                  |
| `apps/api`             | HTTP, Moe, Drizzle migrations (`apps/api/drizzle/`) |
| `packages/shared`      | Contracts both sides import                         |
| `packages/ui`          | Broadsheet components                               |
| `packages/registry`    | Persona/tool loader                                 |
| `packages/simple-data` | Catalog + provider clients                          |
| `packages/knowledge`   | Knowledge helpers used by the API                   |
