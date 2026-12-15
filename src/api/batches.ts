import type { Ctx } from "../ctx.js";
import { parseYouTube, videoUrl } from "../youtube/ids.js";
import { canonicalUrl, knownFeedUrl, platformOf } from "../connectors/rss.js";
import { enqueue } from "../queue/queue.js";
import { audit, upsertItem } from "../services.js";
import type { ItemRef } from "../connectors/types.js";

export interface BatchLine {
  input: string;
  kind?: "video" | "article" | "source";     // what the line will become
  detail?: string;                           // e.g. "YouTube channel", "Substack feed"
  status: "new" | "duplicate_in_list" | "in_library" | "invalid" | "unsupported";
  title?: string;
  externalId?: string;
  itemId?: number; sourceId?: number; error?: string;
}

/** Classify lines without network calls (fast preview, U1 acceptance: 500 lines < 5 s). */
export async function previewLines(ctx: Ctx, text: string): Promise<BatchLine[]> {
  const seen = new Set<string>();
  const out: BatchLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const input = raw.trim();
    if (!input || input.startsWith("#")) continue;
    let url: URL;
    try { url = new URL(/^https?:\/\//i.test(input) ? input : "https://" + input); if (!url.hostname.includes(".")) throw 0; }
    catch { out.push({ input, status: "invalid" }); continue; }
    const yt = parseYouTube(url.toString());
    let line: BatchLine;
    if (yt?.kind === "video") line = { input, kind: "video", detail: "YouTube video", externalId: yt.id, status: "new" };
    else if (yt) line = { input, kind: "source", detail: yt.kind === "playlist" ? "YouTube playlist" : "YouTube channel", status: "new" };
    else if (/youtube\.com|youtu\.be/.test(url.hostname)) line = { input, status: "unsupported", detail: "unknown YouTube URL" };
    else {
      const feed = knownFeedUrl(url.toString());
      const isRoot = url.pathname === "/" || url.pathname === "";
      const looksFeed = /\/(feed|rss|atom)(\.xml)?\/?$|\.xml$|\.rss$/i.test(url.pathname);
      if (feed && !/\/p\//.test(url.pathname) || isRoot || looksFeed) line = { input, kind: "source", detail: `${platformOf(url.toString())} feed`, externalId: feed, status: "new" };
      else line = { input, kind: "article", detail: `${platformOf(url.toString())} article`, externalId: canonicalUrl(url.toString()), status: "new" };
    }
    const key = line.externalId ?? input.toLowerCase();
    if (seen.has(key)) line.status = "duplicate_in_list";
    seen.add(key);
    out.push(line);
  }
  // library check in one query per kind
  const vids = out.filter(l => l.kind === "video" && l.status === "new").map(l => l.externalId!);
  const arts = out.filter(l => l.kind === "article" && l.status === "new").map(l => l.externalId!);
  const known = await ctx.db.query<{ type: string; external_id: string; title: string; id: number }>(
    "SELECT type, external_id, title, id FROM items WHERE (type='video' AND external_id = ANY($1)) OR (type='article' AND external_id = ANY($2))", [vids, arts]);
  const k = new Map(known.map(r => [`${r.type}:${r.external_id}`, r]));
  const feeds = out.filter(l => l.kind === "source" && l.externalId).map(l => l.externalId!);
  const knownSources = new Set((await ctx.db.query<{ canonical_ref: string }>("SELECT canonical_ref FROM sources WHERE deleted_at IS NULL AND canonical_ref = ANY($1)", [feeds])).map(r => r.canonical_ref));
  for (const l of out) {
    const hit = l.kind !== "source" ? k.get(`${l.kind}:${l.externalId}`) : undefined;
    if (hit) { l.status = "in_library"; l.title = hit.title; l.itemId = hit.id; }
    if (l.kind === "source" && l.externalId && knownSources.has(l.externalId)) l.status = "in_library";
  }
  return out;
}

export async function confirmBatch(ctx: Ctx, batchId: number, userId: number) {
  const b = await ctx.db.one<{ lines: BatchLine[]; status: string }>("SELECT lines, status FROM batches WHERE id=$1", [batchId]);
  if (!b || b.status !== "preview") return;
  let items = 0, sources = 0;
  for (const l of b.lines) {
    if (l.status !== "new") continue;
    if (l.kind === "video" || l.kind === "article") {
      const url = l.kind === "video" ? videoUrl(l.externalId!) : (/^https?:/i.test(l.input) ? l.input : "https://" + l.input);
      const ref: ItemRef = { type: l.kind, platform: l.kind === "video" ? "youtube" : platformOf(url), externalId: l.externalId!, url };
      l.itemId = (await upsertItem(ctx, ref, { batchId })).id; items++;
    } else if (l.kind === "source") {
      await enqueue(ctx.db, "resolve_input", { input: l.input, batchId, userId }, { dedupeKey: `resolve:${batchId}:${l.input}` });
      sources++;
    }
  }
  await ctx.db.query("UPDATE batches SET lines=$2, status='confirmed' WHERE id=$1", [batchId, JSON.stringify(b.lines)]);
  await audit(ctx, userId, "bulk_add", "batch", batchId, null, { items, sources });
  return { items, sources };
}
