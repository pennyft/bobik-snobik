FROM node:24.14.0-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
FROM base AS build
RUN npm install -g pnpm@10.28.2
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build
RUN pnpm --filter @bobik/api deploy --legacy --prod /release && \
    src=$(dirname "$(realpath apps/api/node_modules/@prisma/client)")/../.prisma && \
    dst=$(dirname "$(realpath /release/node_modules/@prisma/client)")/../.prisma && \
    mkdir -p "$dst" && cp -r "$src/client" "$dst/" && \
    cd /release && node --input-type=module -e "import '@prisma/client';import '@bobik/shared/weight'"

FROM build AS migrate
WORKDIR /srv/apps/api
USER node
ENTRYPOINT ["node","--env-file=/run/secrets/owner_env","node_modules/prisma/build/index.js","migrate","deploy"]

FROM base AS api
ENV NODE_ENV=production API_BIND=container
COPY --from=build /release/node_modules ./node_modules
COPY --from=build /srv/apps/api/package.json ./
COPY --from=build /srv/apps/api/dist ./dist
USER node
CMD ["node","--env-file=/run/secrets/api_env","dist/main.js"]

FROM postgres:17.12-bookworm AS ops
COPY --from=base /usr/local/bin/node /usr/local/bin/node
COPY infra/backup/*.mjs infra/backup/reconcile.sql /ops/
RUN node --version
USER 1000:1000
ENTRYPOINT ["node","--env-file=/run/secrets/ops_env","/ops/ops.mjs"]

FROM base AS telegram
COPY infra/backup/telegram.mts /ops/
USER node
ENTRYPOINT ["node","--env-file=/run/secrets/telegram_env","/ops/telegram.mts"]

FROM caddy:2.10.2-alpine AS web
COPY --from=build /srv/apps/web/dist /srv
COPY infra/caddy/Caddyfile /etc/caddy/Caddyfile
