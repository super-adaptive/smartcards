# syntax=docker/dockerfile:1
# Smartcards: the server and the built client in one image. Settings: docs/deployment.md.
# Everything that runs a command runs on the build machine's own platform: the dependencies hold no native code, so one
# build serves every architecture without emulation. The last stage only copies.
ARG BUN_VERSION=1.3.5

FROM --platform=$BUILDPLATFORM oven/bun:${BUN_VERSION} AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
RUN bun run build && mkdir /empty

FROM --platform=$BUILDPLATFORM oven/bun:${BUN_VERSION} AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production --ignore-scripts

FROM oven/bun:${BUN_VERSION}-slim
WORKDIR /app
ENV NODE_ENV=production \
    SMARTCARDS_LISTEN_HOST=0.0.0.0 \
    SMARTCARDS_LISTEN_PORT=4020 \
    SMARTCARDS_PUBLIC_URL=http://localhost:4020 \
    SMARTCARDS_STORAGE=file:/data
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json LICENSE THIRD_PARTY_LICENSES.md ./
COPY scripts ./scripts
COPY src ./src
COPY --from=build /app/dist ./dist
COPY --from=build --chown=1000:1000 /empty /data
USER 1000:1000
VOLUME /data
EXPOSE 4020
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s \
  CMD ["bun", "-e", "const r = await fetch(`http://127.0.0.1:${process.env.SMARTCARDS_LISTEN_PORT}/healthz`); process.exit(r.ok ? 0 : 1)"]
CMD ["bun", "src/server/main.ts"]
