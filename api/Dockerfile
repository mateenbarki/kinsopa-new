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

# Which build this is: `docker build --build-arg BUILD_REVISION=$(git rev-parse --short HEAD)`.
# The API reports it on /healthz, so a deployed container can be matched to a
# commit instead of assumed to be current.
ARG BUILD_REVISION=unknown
LABEL org.opencontainers.image.revision=${BUILD_REVISION}
ENV BUILD_REVISION=${BUILD_REVISION}

# The binaries are looked up by name first, so /usr/bin must be on PATH. The base
# image already sets this; it is stated here so a later base-image change cannot
# silently drop it. The API also falls back to absolute paths when PATH is
# overridden at run time.
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# ffmpeg inspects and renders uploaded media, and the same package ships ffprobe.
# Both are installed in the runtime stage — the stage that actually serves
# requests, not only during the build — and asserted here, so an image that
# cannot find them fails the build instead of deploying and failing on the first
# upload. The `command -v` lines print the resolved paths into the build log.
RUN apk add --no-cache ffmpeg \
  && command -v ffmpeg \
  && command -v ffprobe \
  && test -x /usr/bin/ffmpeg \
  && test -x /usr/bin/ffprobe \
  && ffmpeg -version | head -n 1 \
  && ffprobe -version | head -n 1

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

# Checked again as the user the server actually runs as: the install above ran as
# root, and an image whose binaries only work for root would otherwise deploy and
# fail on the first upload with "ffprobe is not installed".
RUN command -v ffmpeg \
  && command -v ffprobe \
  && ffmpeg -version >/dev/null \
  && ffprobe -version >/dev/null

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Run migrations as a one-off job before the service starts:
#   node dist/db/migrate.js && node dist/db/seed.js
CMD ["node", "dist/server.js"]
