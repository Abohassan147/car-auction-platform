# The API image. Build it from the repository root, because the server imports the
# shared rules by path:
#
#   docker build -f api/Dockerfile -t market-auction-api .

FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY shared ./shared
COPY api/package.json api/package-lock.json ./api/
RUN cd api && npm ci
COPY api ./api
RUN cd api && npm run build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app/api
COPY api/package.json api/package-lock.json ./
# Production dependencies only; the image-processing library fetches the binary for
# this platform here.
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/api/dist ./dist
# The migrations are applied by `node dist/db/migrate.js`, which looks for them here.
COPY api/drizzle ./drizzle
# Where uploads go with MEDIA_STORAGE=disk. A new volume mounted here takes this
# ownership; without it the folder belongs to root and every upload fails.
RUN mkdir -p /data/media && chown node:node /data/media
USER node
EXPOSE 5002
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5002) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "dist/server.js"]
