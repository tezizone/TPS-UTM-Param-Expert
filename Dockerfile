# TPS-UTM-Param Expert — Standalone Node.js 22 Production Container
# Author: Tejinder Pal Singh (www.tezizone.in) | Target Version: 1.0.0

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* bun.lock* ./
RUN npm ci --ignore-scripts || npm install --ignore-scripts

COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
COPY public ./public
COPY server.ts ./

RUN npm run lint && npm run build

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV APP_ENV=production
ENV PORT=3000
ENV DEMO_PROFILE_ENABLED=false
ENV ALLOW_UNSIGNED_UPDATES=false
ENV PLAYWRIGHT_WORKER_ENABLED=false
ENV SQLITE_DB_PATH=/app/data/tps_utm_expert.sqlite

RUN addgroup -S tps && adduser -S -G tps tps \
  && mkdir -p /app/data \
  && chown -R tps:tps /app

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/src/server ./src/server
COPY --from=builder /app/src/shared ./src/shared
COPY --from=builder /app/src/sdk ./src/sdk
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/fixtures ./fixtures
COPY --from=builder /app/.env.example ./.env.example

RUN chown -R tps:tps /app/data

USER tps
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.ts"]
