FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# Litestream binary (pinned) for continuous SQLite replication to object storage.
FROM litestream/litestream:0.3.13 AS litestream

FROM node:24-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5050 DEMO_MODE=false DB_PATH=/app/data/production.sqlite
WORKDIR /app
# CA certificates are required for the Litestream (Go) binary to verify TLS when
# talking to the S3-compatible object store; the slim base image omits them.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm ci --omit=dev && mkdir -p /app/data && chown -R node:node /app
COPY --from=litestream /usr/local/bin/litestream /usr/local/bin/litestream
COPY litestream.yml /etc/litestream.yml
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh
COPY --from=build --chown=node:node /app/dist /app/dist
COPY --chown=node:node server /app/server
COPY --chown=node:node scripts /app/scripts
USER node
EXPOSE 5050
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:5050/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
ENTRYPOINT ["/app/docker-entrypoint.sh"]
