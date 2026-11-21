# Mally on a VPS. Build context: the repository root (docker-compose.yml sets it).
#   target app: the API (Node 22, one bundled file, no node_modules)
#   target web: Caddy with the built React app; HTTPS (Let's Encrypt) and the proxy to the API

FROM node:22-bookworm-slim AS build
WORKDIR /src
# Workspace manifests first, so dependencies are cached until package-lock.json changes.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY packages/shared/package.json packages/shared/
# The mobile app is not deployed here, so its dependencies are skipped.
RUN npm ci --no-audit --no-fund --include-workspace-root -w @pfm/shared -w @pfm/api -w @pfm/web
COPY . .
RUN npm run build -w @pfm/web && node deploy/vps/build-server.mjs

FROM node:22-bookworm-slim AS app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4000
WORKDIR /app
COPY --from=build /src/dist-server/ ./
COPY deploy/vps/scripts/daily-jobs.mjs ./daily-jobs.mjs
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--enable-source-maps", "index.mjs"]

FROM caddy:2.10-alpine AS web
# Caddy runs as an unprivileged user (uid/gid 10001), never root. It writes only to /data
# (certificates, instance id) and /config (autosave), both volumes; the site (/srv) and the
# Caddyfile stay root-owned and read-only. New volumes copy this ownership from the image;
# volumes created before (owned by root) are handed over once by the web-volumes service.
# The base image gives /usr/bin/caddy a file capability (cap_net_bind_service). A non-root process
# under no-new-privileges may not exec a file that grants capabilities ("operation not permitted"),
# and it isn't needed (ports < 1024 come from the sysctl in docker-compose.yml): copying the binary
# with install drops the capability, keeping the same file.
RUN install -m 0755 /usr/bin/caddy /usr/bin/caddy.nocap && mv /usr/bin/caddy.nocap /usr/bin/caddy \
 && addgroup -S -g 10001 caddy \
 && adduser -S -D -H -u 10001 -G caddy -s /sbin/nologin caddy \
 && mkdir -p /data/caddy /config/caddy \
 && chown -R 10001:10001 /data /config
COPY deploy/vps/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /src/apps/web/dist /srv
USER 10001:10001
