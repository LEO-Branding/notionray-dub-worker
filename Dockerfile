# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim
# ffmpeg/ffprobe (src/longTieng/amThanh.ts, gomFile.ts) and yt-dlp (src/phuDe/ytdlp.ts) are
# invoked as external binaries via execa/PATH, not npm packages — must be on PATH in the runtime image.
# `yt-dlp[default]` pulls in yt-dlp-ejs, the JS challenge solver that `--js-runtimes node`
# (src/phuDe/ytdlp.ts) executes with this image's own Node.
# YTDLP_REFRESH is a cache-buster: Docker reuses this layer forever otherwise, so yt-dlp would
# stay frozen at the first build after YouTube breaks it. Pass a new value to re-run the pip step:
#   docker compose build --build-arg YTDLP_REFRESH=$(date +%s)
# (BuildKit only keys the cache on args the RUN actually references, hence the echo.)
ARG YTDLP_REFRESH=1
RUN echo "yt-dlp refresh: ${YTDLP_REFRESH}" \
  && apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip \
  && pip3 install -U --break-system-packages "yt-dlp[default]" \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
ENV NODE_ENV=production
CMD ["node", "dist/index.js"]
