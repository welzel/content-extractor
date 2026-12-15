import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Ctx } from "../ctx.js";

const MAX_IMAGES = 15;
const MAX_BYTES = 5 * 1024 * 1024;
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/svg+xml": "svg", "image/avif": "avif" };

/**
 * Download images referenced in markdown to ASSETS_DIR/<itemId>/ and rewrite URLs to /assets/...
 * Failures keep the original URL. Returns rewritten markdown and stored asset rows.
 */
export async function storeImages(ctx: Ctx, itemId: number, md: string) {
  const urls = [...new Set([...md.matchAll(/!\[[^\]]*\]\((https?:[^)\s]+)[^)]*\)/g)].map(m => m[1]))].slice(0, MAX_IMAGES);
  const stored: { url: string; key: string; bytes: number }[] = [];
  for (const url of urls) {
    try {
      const res = await ctx.fetch(url, { headers: { "user-agent": ctx.config.USER_AGENT }, signal: AbortSignal.timeout(20_000) });
      const type = (res.headers.get("content-type") ?? "").split(";")[0];
      if (!res.ok || !EXT[type]) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_BYTES || buf.length < 500) continue;
      const key = `${itemId}/${createHash("sha1").update(url).digest("hex").slice(0, 16)}.${EXT[type]}`;
      await mkdir(join(ctx.config.ASSETS_DIR, String(itemId)), { recursive: true });
      await writeFile(join(ctx.config.ASSETS_DIR, key), buf);
      stored.push({ url, key, bytes: buf.length });
    } catch { /* keep original URL */ }
  }
  let out = md;
  for (const s of stored) out = out.split(s.url).join(`/assets/${s.key}`);
  for (const s of stored) {
    await ctx.db.query("INSERT INTO assets(item_id, storage_key, source_url, bytes) VALUES ($1,$2,$3,$4)", [itemId, s.key, s.url, s.bytes]);
  }
  return { markdown: out, count: stored.length };
}
