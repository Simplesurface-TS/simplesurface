# Blitz (Simplesurface)

Analyst workspace: **Moe** (conversational agent) plus a **canvas** of durable artifacts, **documents**, sources, and credits. Public beta. Built by Simplesurface Technology Solutions.

The living technical map is [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Binding decisions live in [`docs/adr/`](docs/adr/).

## Using Simplesurface

How the product works, page by page. These are the help pages in [`packages/shared/help`](packages/shared/help): the same files the app shows under Help, the public site publishes at [simplesurface.ai/docs](https://simplesurface.ai/docs), and Moe answers "how do I…" questions from. How they stay in step with what ships: [`docs/DOCS-SYSTEM.md`](docs/DOCS-SYSTEM.md).

<!-- help-docs:start (written by `pnpm help:readme` from packages/shared/help; edit the pages, not this list) -->

### Getting started

- [What Simplesurface is](packages/shared/help/01-what-simplesurface-is.md) — A workspace where you research with Moe and build the simpledoc you'll hand over.
- [Your first simpledoc](packages/shared/help/02-your-first-simpledoc.md) — From a first question to a document you can share, in five steps.

### Moe

- [Asking Moe](packages/shared/help/03-asking-moe.md) — How to ask, send, stop and follow up, and what the $ and $$ switch does.
- [Sources and citations](packages/shared/help/04-sources-and-citations.md) — Where Moe's facts come from, and how to check them.
- [Giving Moe your files](packages/shared/help/05-giving-moe-your-files.md) — Attach files and pictures to a question, or point Moe at a file already in the workspace.
- [Past conversations](packages/shared/help/06-past-conversations.md) — Find, reopen, branch and delete your chats with Moe.

### The simpledoc

- [The simpledoc](packages/shared/help/07-the-simpledoc.md) — The live document you build from Moe's answers, and how to edit it.
- [How Moe adds to the simpledoc](packages/shared/help/08-how-moe-adds-to-the-simpledoc.md) — Answers go into the simpledoc only when you ask, and you can always take them back out.

### Files

- [Files made from the simpledoc](packages/shared/help/09-files-made-from-the-simpledoc.md) — Making a file with Moe - a slide deck you can present, a DOCX file or an XLSX spreadsheet - changing or renaming a deck by asking, and what it costs.
- [Downloading and sharing](packages/shared/help/10-downloading-and-sharing.md) — Save a file to your computer, or send someone a read-only link.

### Workspaces

- [Workspaces](packages/shared/help/11-workspaces.md) — One workspace per piece of work - make, find, rename, archive and delete them.
- [Files and sources](packages/shared/help/12-files-and-sources.md) — Add files to a workspace, organise them, and find the sources you saved.
- [The canvas](packages/shared/help/13-the-canvas.md) — A free board for blocks of text, tables and images, next to your chat and documents.
- [Office files and PDFs](packages/shared/help/14-office-files-and-pdfs.md) — Open and edit DOCX, XLSX and PPTX files, and read and pick from PDFs.
- [People and roles](packages/shared/help/15-people-and-roles.md) — Working with colleagues - invites by email or link, Can edit and Can view, the Team thread, shared blocks and checking out the simpledoc. (in the app while working with colleagues is on)

### Account

- [Your settings](packages/shared/help/16-your-settings.md) — Your account and data - the account menu, Billing, your sign-in details, and deleting your account.
- [Paying and what things cost](packages/shared/help/17-paying-and-what-things-cost.md) — Money - your balance, adding funds, and what each answer, addition and file costs, in US dollars.

### Files

- [Styles](packages/shared/help/18-styles.md) — A style is the colours, type and feel of your slides - how one is chosen, and changing it later.
- [Your own template](packages/shared/help/19-your-own-template.md) — Use your company's style - colours, fonts and logo - by adding your own template (.pptx or .potx) to a workspace.

<!-- help-docs:end -->

## Quick start

```bash
# 1. Install dependencies (requires Node 22.20+ and pnpm 10.34.4+; `corepack enable` picks pnpm up)
pnpm install

# 2. Start PostgreSQL + Redis
docker compose up -d

# 3. Create the two database roles, once: see "Local Postgres roles" in docs/setup.md

# 4. Copy environment variables, then put the role passwords you chose into the two database URLs
cp .env.example .env
cp .env apps/api/.env
grep -v '^PORT=' .env > apps/web/.env.local   # PORT is the API's port

# 5. Build the workspace packages, then run database migrations
pnpm turbo run build --filter="./packages/*"
pnpm db:migrate

# 6. Start development servers
pnpm dev
```

- Frontend: http://localhost:3000
- API: http://localhost:8080
- Health check: http://localhost:8080/health

Postgres role split and Clerk keys: [`docs/setup.md`](docs/setup.md). Compose starts Redis; set `REDIS_URL`. If it is unset, the API’s HTTP rate limiter falls back to in-memory (fine for one process; not for multi-instance or SSE resume / simple.data cache).

## Monorepo

- `apps/web` — Next.js 15 App Router (workspace, marketing, admin)
- `apps/api` — Fastify API (Moe, canvas, documents, billing, RLS)
- `packages/shared` — Zod contracts and types (API ↔ web)
- `packages/ui` — Broadsheet design system (shadcn/ui + Tailwind)
- `packages/simple-data` — World Bank / FRED indicator catalog (server-side)
- `packages/registry` — Load personas and tools from disk
- `packages/knowledge` — Workspace knowledge helpers
- `packages/tsconfig` — Shared TypeScript configs
- `packages/simpledoc` — Document model
- `packages/sheets-engine` — Spreadsheet engine
- `apps/file-box` — Python sandbox image for Moe's file jobs
- `apps/slide-render` — Deck renderer service
- `services/research-loop` — Python research service (own Dockerfile; not a pnpm workspace)

## Tech stack

TypeScript, Next.js 15, Fastify, PostgreSQL + pgvector, Drizzle, Redis, Zustand, Clerk, OnlyOffice (Word/Excel/PowerPoint in the doc panel), React Flow (canvas), shadcn/ui, Tailwind CSS v4, Turborepo, pnpm.

Office editing is OnlyOffice. Plate and Univer are retired; do not add them back.

## Running your own copy

The quick start above is enough for local development. Production needs PostgreSQL with pgvector, Redis, a Clerk application, object storage, at least one model provider key, and an ONLYOFFICE Document Server for Office editing (run separately; it is AGPL-licensed software from Ascensio System SIA). [`docs/setup.md`](docs/setup.md) and [`.env.example`](.env.example) list the settings. Our own deployment scripts are not part of this repository.

## Licence

GNU Affero General Public License v3. See [LICENSE](LICENSE), and [NOTICE](NOTICE) for third-party material and what the licence does not cover. If you run a modified copy as a network service, the AGPL requires you to offer its source to your users.

"Simplesurface" and "Moe" are trademarks and are not licensed with the code: see [TRADEMARKS.md](TRADEMARKS.md).

To report a security problem, see [SECURITY.md](SECURITY.md). To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md).
