# Kinsopa

Post to every platform at once. One post, adjusted for each network, published to all your
connected accounts together.

- `web/` — React + Vite + Tailwind front end
- `api/` — Node + Fastify API, PostgreSQL (Drizzle), pg-boss queue
- `shared/` — zod schemas, platform capability rules, shared types

## Docs

- `SPEC.md` — the product specification (source of truth for behaviour)
- `DEPLOY.md` — Cloudflare, Northflank, Clerk, Polar and DNS setup
- `docs/integrations/` — **every integration, step by step**: developer accounts, OAuth,
  tokens, publishing adapters, media relay, scheduling, and one file per platform
  (`docs/integrations/README.md` is the index)

## Local development

```bash
pnpm install
pnpm --filter @kinsopa/shared build
pnpm db:migrate && pnpm db:seed
pnpm dev            # api on :8787, web on :3000
```

Environment variables are listed in `.env.example` and in `docs/integrations/README.md`.
