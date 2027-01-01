# Kinsopa API — production image for Northflank.
# Multi-stage: install with the workspace lockfile, build TypeScript, then run
# only the compiled output and the production dependencies.

FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@12.31.0 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* tsconfig.base.json ./
COPY shared/package.json ./shared/
COPY api/package.json ./api/
RUN pnpm install --frozen-lockfile --filter @kinsopa/api --filter @kinsopa/shared

FROM deps AS build
COPY shared ./shared
COPY api ./api
RUN pnpm --filter @kinsopa/shared build \
  && pnpm --filter @kinsopa/api build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8787

# ffmpeg (and the ffprobe binary shipped in the same package) inspect and render
# uploaded media. Installed in the runtime stage so the binaries exist in the
# image that actually serves requests, not only during the build.
RUN apk add --no-cache ffmpeg \
  && ffmpeg -version >/dev/null \
  && ffprobe -version >/dev/null

RUN addgroup -S kinsopa && adduser -S kinsopa -G kinsopa

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=build /app/shared ./shared
COPY --from=build /app/api/package.json ./api/package.json
COPY --from=build /app/api/node_modules ./api/node_modules
COPY --from=build /app/api/dist ./api/dist
COPY --from=build /app/api/drizzle ./api/drizzle

RUN mkdir -p /tmp/kinsopa-media && chown -R kinsopa:kinsopa /tmp/kinsopa-media
USER kinsopa
WORKDIR /app/api

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Run migrations as a one-off job before the service starts:
#   node dist/db/migrate.js && node dist/db/seed.js
CMD ["node", "dist/server.js"]
