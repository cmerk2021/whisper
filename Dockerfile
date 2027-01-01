# syntax=docker/dockerfile:1.7

# ---------- build: compile TypeScript ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# ---------- deps: production node_modules only ----------
# Both native modules ship prebuilt binaries for linux amd64 and arm64 (glibc):
#   - better-sqlite3 bundles them in its tarball (prebuilds/<platform>.node)
#   - sharp pulls them in as platform-specific optional packages (@img/sharp-linux-*)
# Install scripts are skipped so npm never falls back to compiling from source.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts \
 && npm cache clean --force \
 # Fail the build early if either native module cannot load on this platform.
 && node -e "new (require('better-sqlite3'))(':memory:').prepare('select 1').get(); require('sharp')"

# ---------- runtime ----------
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    DATABASE_PATH=/data/whisper.db \
    PORT=3000
WORKDIR /app
RUN mkdir -p /data && chown node:node /data
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY public ./public
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/index.js"]
