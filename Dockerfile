# Content Extractor: server + worker + web UI in one container
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run web:build

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 ca-certificates curl \
 && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
 && chmod +x /usr/local/bin/yt-dlp && rm -rf /var/lib/apt/lists/*
# yt-dlp needs a JavaScript runtime for YouTube (since late 2025)
COPY --from=denoland/deno:bin /deno /usr/local/bin/deno
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY src ./src
COPY scripts/entrypoint.sh ./scripts/entrypoint.sh
ENV NODE_ENV=production PORT=8080 ASSETS_DIR=/data/assets
EXPOSE 8080
ENTRYPOINT ["sh", "scripts/entrypoint.sh"]
