#!/bin/sh
# Keep yt-dlp current: YouTube changes often and yt-dlp ships fixes fast.
if [ "${YTDLP_AUTO_UPDATE:-true}" = "true" ]; then yt-dlp -U >/dev/null 2>&1 || echo "yt-dlp update skipped"; fi
mkdir -p "$ASSETS_DIR"
exec npx tsx src/main.ts
