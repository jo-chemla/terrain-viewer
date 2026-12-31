# syntax=docker/dockerfile:1.7
# Terrain Viewer MCP server, for a public HTTPS host (claude.ai and ChatGPT
# reach a connector by URL). Two targets: `mcp` (default, with a Chromium,
# 1.6 GB; built and run on 2026-11-20 with Docker Desktop, linux/amd64: a
# slope view in 3D renders in 9 s without a GPU) and `mcp-slim` (no
# browser, for a small host). Not yet run on a server.
#
# Build from the repository root (the bundle step reads lib/); what is sent
# to the build is listed in mcp/Dockerfile.dockerignore:
#   docker build -f mcp/Dockerfile -t terrain-viewer-mcp .
#   docker run -p 3300:3300 -e TV_ALLOWED_HOSTS=mcp.example.com -e TV_PUBLIC_URL=https://mcp.example.com -v tv-pictures:/data/pictures terrain-viewer-mcp
# or mcp/docker-compose.yml (a Portainer stack, with the tile service). The
# server renders with the tile service's engine (../tile-server), copied in
# below; the tile service has its own image (tile-server/Dockerfile). Both
# are published by .github/workflows/docker-publish.yml as
# ghcr.io/iconem/terrain-viewer-mcp and ghcr.io/iconem/terrain-viewer-tiles.
#
# No .env is copied and import.meta.env is empty in the bundle (build.mjs):
# no key can reach the image.

# 1. The app's code bundled for Node (tile-server/generated). Needs the root dependencies.
FROM node:22-slim AS bundle
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY patches ./patches
COPY docs/package.json docs/package.json
COPY slides/package.json slides/package.json
COPY theme-editor/package.json theme-editor/package.json
# The elevation packages the app's protocols are built on (workspace packages, read as source).
COPY packages ./packages
RUN pnpm install --frozen-lockfile --ignore-scripts --filter .
COPY lib ./lib
COPY components ./components
COPY hooks ./hooks
COPY src ./src
COPY docs/src/generated/url-params.json docs/src/generated/url-params.json
COPY tile-server ./tile-server
RUN cd tile-server && pnpm install --frozen-lockfile && node build.mjs

# 2. The server without a browser: every tool that computes (elevation,
# statistics, GeoTIFF, find_areas, terrain_features, marks) and the pictures
# of flat views, which the direct engine draws in Node. 650 MB; run on
# 2026-12-31 limited to 512 MB (355 MB used after a dozen calls; give it
# 1 GB): the image for a small public host.
#   docker build -f mcp/Dockerfile --target mcp-slim -t terrain-viewer-mcp:slim .
# What it cannot do: the screenshot tool on a 3D, tilted or split view or a
# view with marks (it says so); the view in the conversation is the app
# itself and does not need it.
FROM node:22-slim AS mcp-slim
RUN apt-get update && apt-get install -y --no-install-recommends fontconfig ca-certificates && rm -rf /var/lib/apt/lists/*
# Noto Sans, the font of the app's map labels (MapLibre's "Noto Sans
# Bold" glyphs): the direct engine's contour labels are drawn with it.
# Pinned to a commit of notofonts.github.io, checked by hash.
ARG NOTO=https://raw.githubusercontent.com/notofonts/notofonts.github.io/c6f674cf56243b4c0b650134a9020e047eab702e/fonts/NotoSans/hinted/ttf
ADD --checksum=sha256:1df075a380fc7cb898acf64c1f7b3b4dd780de3caa860178bf929de35817a913 ${NOTO}/NotoSans-Bold.ttf /usr/share/fonts/truetype/noto/NotoSans-Bold.ttf
ADD --checksum=sha256:478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823 ${NOTO}/NotoSans-Regular.ttf /usr/share/fonts/truetype/noto/NotoSans-Regular.ttf
RUN chmod 644 /usr/share/fonts/truetype/noto/*.ttf && fc-cache -f
RUN corepack enable
WORKDIR /app/tile-server
COPY tile-server/package.json tile-server/pnpm-lock.yaml tile-server/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod && pnpm store prune
COPY tile-server/*.mjs ./
COPY --from=bundle /repo/tile-server/generated ./generated
WORKDIR /app/mcp
COPY mcp/package.json mcp/pnpm-lock.yaml mcp/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod && pnpm store prune
COPY mcp/server.mjs mcp/tools.mjs mcp/data-tools.mjs mcp/geo.mjs mcp/marks.mjs mcp/area-tools.mjs mcp/view.html ./

# The rendered pictures, kept a week, and the marks too large for a link,
# kept thirty days: on a volume they survive a restart.
RUN mkdir -p /data/pictures /data/marks && chown node:node /data/pictures /data/marks
ENV PORT=3300 PICTURE_CACHE_DIR=/data/pictures MARKS_DIR=/data/marks TV_NO_BROWSER=1 NODE_ENV=production
VOLUME ["/data/pictures", "/data/marks"]
EXPOSE 3300
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3300)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
USER node
CMD ["node", "server.mjs"]

# 3. The same with a Chromium for the renderer (about 1.6 GB, 1 GB of memory
# or more): every picture. The default target.
FROM mcp-slim AS mcp
USER root
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation && rm -rf /var/lib/apt/lists/*
ENV CHROME_PATH=/usr/bin/chromium TV_SOFTWARE_GL=1 TV_NO_BROWSER=
USER node
