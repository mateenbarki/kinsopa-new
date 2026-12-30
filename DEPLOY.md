# Deploying Kinsopa

Web: Cloudflare Workers static assets (`kinsopa.com`). API: Northflank (`api.kinsopa.com`).
Variable names and notes are in `.env.example`. Nothing here has been deployed yet.

## Database

Create a PostgreSQL 16 database (a Northflank add-on works) and keep its connection string.

## API (Northflank)

1. Build from this repository with Dockerfile `api/Dockerfile` and build context `/`.
2. Port 8787, health check `GET /healthz`.
3. Runtime variables: `DATABASE_URL`, `WEB_ORIGIN=https://kinsopa.com` (first entry is also used
   for invitation links), `API_PUBLIC_URL=https://api.kinsopa.com`, `CLERK_SECRET_KEY`,
   `CLERK_WEBHOOK_SECRET`, `TOKEN_ENCRYPTION_KEY`, optionally `CLERK_JWT_KEY`.
4. Before each release, run as a one-off job from the same image:
   `node dist/db/migrate.js && node dist/db/seed.js`

## Billing (Polar)

1. In Polar (start in sandbox) create four recurring products: Creator $35/month and
   $350/year, Agency $99/month and $990/year. No trial.
2. Create an access token with checkout, customer session and subscription write scopes.
3. Add a webhook to `https://api.kinsopa.com/v1/webhooks/polar` for all `subscription.*` events.
4. Set on the API: `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, `POLAR_SERVER`
   (`sandbox` or `production`), `POLAR_PRODUCT_CREATOR_MONTHLY`, `POLAR_PRODUCT_CREATOR_YEARLY`,
   `POLAR_PRODUCT_AGENCY_MONTHLY`, `POLAR_PRODUCT_AGENCY_YEARLY`.

Free access for testers and platform reviewers (they sign up first), run on the API service:

```sh
pnpm --filter @kinsopa/api complimentary grant someone@example.com   # or: revoke
```

In the production image: `node dist/scripts/access.js grant someone@example.com`.

## Web (Cloudflare)

Build variables: `VITE_CLERK_PUBLISHABLE_KEY`, `VITE_API_URL=https://api.kinsopa.com`.

```sh
pnpm install --frozen-lockfile
pnpm --filter @kinsopa/shared build
pnpm --filter @kinsopa/web run deploy   # vite build, then wrangler deploy
```

Attach `kinsopa.com` as a custom domain of the `kinsopa-web` Worker.

## Clerk

1. Create the application and add `kinsopa.com` as its production domain.
2. Add a webhook to `https://api.kinsopa.com/v1/webhooks/clerk` for `user.created`,
   `user.updated` and `user.deleted`; put its signing secret in `CLERK_WEBHOOK_SECRET`.

## Local development

```sh
pnpm install
export DATABASE_URL=postgres://user:password@localhost:5432/kinsopa
pnpm db:migrate && pnpm db:seed
pnpm dev                                   # web :3000, API :8787
pnpm test                                  # needs DATABASE_URL, migrated
```

The API reads the process environment only; it does not load `.env` files.
