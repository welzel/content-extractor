import { createHash } from "node:crypto";
import type { Ctx } from "../ctx.js";
import { getText, HttpError } from "../ctx.js";
import { enqueue, PermanentError, RetryLater, type Job, type JobKind } from "../queue/queue.js";
import { connectorForSource } from "../connectors/index.js";
import { fetchTranscript, segmentsToMarkdown, TranscriptError } from "../youtube/transcript.js";
import { extractArticle, htmlToMarkdown, textLength } from "../pipeline/fulltext.js";
import { storeImages } from "../pipeline/images.js";
import { extractItem } from "../extraction/extract.js";
import { BudgetExceeded } from "../llm/openrouter.js";
import { createSource, resolveInput, rowToSource, setItemState, upsertItem } from "../services.js";

export type Handler = (ctx: Ctx, payload: any, job: Job) => Promise<void>;

/** Captions often appear hours after upload: retry schedule (seconds) for young videos. */
const CAPTION_RETRY = [900, 3600, 21600, 86400];

async function analyzeSource(ctx: Ctx, { sourceId }: { sourceId: number }) {
  const row = await ctx.db.one("SELECT * FROM sources WHERE id=$1", [sourceId]);
  if (!row) return;
  try {
    const analysis = await connectorForSource(row).analyze(ctx, rowToSource(row));
    await ctx.db.query("INSERT INTO source_analyses(source_id, result) VALUES ($1,$2)", [sourceId, JSON.stringify(analysis)]);
    await ctx.db.query("UPDATE sources SET status = CASE WHEN status='analyzing' THEN 'awaiting_backfill' ELSE status END, last_error=NULL WHERE id=$1", [sourceId]);
  } catch (e) {
    await ctx.db.query("UPDATE sources SET last_error=$2 WHERE id=$1", [sourceId, String(e).slice(0, 1000)]);
    throw e;
  }
}

async function backfillSource(ctx: Ctx, { sourceId, mode }: { sourceId: number; mode: any }) {
  const row = await ctx.db.one("SELECT * FROM sources WHERE id=$1 AND deleted_at IS NULL", [sourceId]);
  if (!row) return;
  const refs = await connectorForSource(row).backfill(ctx, rowToSource(row), mode);
  for (const r of refs) await upsertItem(ctx, r, { sourceId });
  ctx.log("backfill done", { sourceId, items: refs.length });
}

async function pollSource(ctx: Ctx, { sourceId }: { sourceId: number }) {
  const row = await ctx.db.one("SELECT * FROM sources WHERE id=$1 AND deleted_at IS NULL", [sourceId]);
  if (!row || !row.sync_enabled || row.status === "paused") return;
  try {
    const { items, state } = await connectorForSource(row).poll(ctx, rowToSource(row), row.poll_state ?? {});
    let created = 0;
    for (const r of items) if ((await upsertItem(ctx, r, { sourceId })).isNew) created++;
    await ctx.db.query(
      `UPDATE sources SET poll_state=$2, last_polled_at=now(), next_poll_at=now() + (poll_interval_s || ' seconds')::interval,
         consecutive_failures=0, last_error=NULL, status = CASE WHEN status='error' THEN 'active' ELSE status END WHERE id=$1`,
      [sourceId, JSON.stringify(state)]);
    if (created) ctx.log("poll: new items", { sourceId, created });
  } catch (e) {
    // back off: 2^failures x interval, max 1 day; error state after 5 failures
    await ctx.db.query(
      `UPDATE sources SET last_polled_at=now(), consecutive_failures=consecutive_failures+1, last_error=$2,
         next_poll_at = now() + (least(86400, poll_interval_s * power(2, consecutive_failures)) || ' seconds')::interval,
         status = CASE WHEN consecutive_failures + 1 >= 5 THEN 'error' ELSE status END WHERE id=$1`,
      [sourceId, String(e).slice(0, 1000)]);
    throw new PermanentError(String(e), "poll_failed");   // next poll is scheduled; no job retry
  }
}

async function sourceFilters(ctx: Ctx, itemId: number) {
  const rows = await ctx.db.query<{ filters: any }>("SELECT s.filters FROM source_items si JOIN sources s ON s.id=si.source_id WHERE si.item_id=$1 AND s.deleted_at IS NULL", [itemId]);
  // an item is excluded only if every linked source excludes it (manual adds never filter)
  const manual = (await ctx.db.one("SELECT 1 AS x FROM source_items WHERE item_id=$1 AND batch_id IS NOT NULL", [itemId])) != null;
  if (manual || !rows.length) return { excludeShorts: false, excludeLive: false };
  return { excludeShorts: rows.every(r => r.filters?.excludeShorts), excludeLive: rows.every(r => r.filters?.excludeLive) };
}

const hash = (s: string) => createHash("sha1").update(s.replace(/\s+/g, " ").trim()).digest("hex");

async function storeContent(ctx: Ctx, item: any, c: { kind: string; markdown: string; segments?: unknown; method: string; title?: string; author?: string; publishedAt?: Date; paywalled?: boolean; meta?: object }) {
  const h = hash(c.markdown);
  const dup = await ctx.db.one<{ id: number }>("SELECT id FROM items WHERE content_hash=$1 AND id<>$2 AND deleted_at IS NULL LIMIT 1", [h, item.id]);
  const v = await ctx.db.one<{ v: number }>("SELECT coalesce(max(version),0)+1 AS v FROM item_content WHERE item_id=$1", [item.id]);
  await ctx.db.query("INSERT INTO item_content(item_id, version, kind, markdown, segments, method) VALUES ($1,$2,$3,$4,$5,$6)",
    [item.id, v!.v, c.kind, c.markdown, c.segments ? JSON.stringify(c.segments) : null, c.method]);
  await ctx.db.query(
    `UPDATE items SET title=coalesce($2,title), author=coalesce($3,author), published_at=coalesce(published_at,$4),
       paywalled=$5, content_hash=$6, meta = (meta - 'feedHtml') || $7::jsonb,
       search = setweight(to_tsvector('english', coalesce($2,title,'')), 'A') || to_tsvector('english', left($8, 200000)),
       updated_at=now() WHERE id=$1`,
    [item.id, c.title ?? null, c.author ?? null, c.publishedAt ?? null, !!c.paywalled, h, JSON.stringify(c.meta ?? {}), c.markdown]);
  if (dup) {
    await ctx.db.query("INSERT INTO item_relations(from_item_id, to_item_id, relation) VALUES ($1,$2,'duplicate_of') ON CONFLICT DO NOTHING", [item.id, dup.id]);
    await setItemState(ctx, item.id, "duplicate", null, `same content as item ${dup.id}`);
    return;
  }
  await setItemState(ctx, item.id, "fetched");
  await enqueue(ctx.db, "extract_item", { itemId: item.id }, { dedupeKey: `extract:${item.id}`, maxAttempts: 4 });
}

async function fetchVideo(ctx: Ctx, item: any, job: Job) {
  const attempt = async (provider: string, ok: boolean, code?: string) => {
    await ctx.db.query("INSERT INTO fetch_attempts(item_id, provider, ok, error_code) VALUES ($1,$2,$3,$4)", [item.id, provider, ok, code ?? null]);
  };
  let r;
  try { r = await fetchTranscript(ctx, item.external_id, "en", undefined, attempt); }
  catch (e) {
    if (e instanceof TranscriptError) {
      if (e.code === "unavailable") { await setItemState(ctx, item.id, "failed", "unavailable", e.message); throw new PermanentError(e.message, "unavailable"); }
      if (e.code === "blocked" || e.code === "rate_limited") throw new RetryLater(e.message, 3600, e.code);
    }
    throw e;
  }
  const m = r.meta;
  const f = await sourceFilters(ctx, item.id);
  if ((f.excludeShorts && m.isShort) || (f.excludeLive && m.isLive)) {
    await ctx.db.query("UPDATE items SET title=coalesce($2,title) WHERE id=$1", [item.id, m.title ?? null]);
    await setItemState(ctx, item.id, "skipped", "filtered", m.isShort ? "Short" : "live stream");
    return;
  }
  if (!r.segments) {
    const ageH = m.publishedAt ? (Date.now() - +m.publishedAt) / 36e5 : 999;
    const n = job.attempts - 1;
    await ctx.db.query("UPDATE items SET title=coalesce($2,title), author=coalesce($3,author), published_at=coalesce(published_at,$4) WHERE id=$1",
      [item.id, m.title ?? null, m.channelTitle ?? null, m.publishedAt ?? null]);
    if (ageH < 48 && n < CAPTION_RETRY.length) throw new RetryLater("no captions yet", CAPTION_RETRY[n], "no_captions_yet");
    await setItemState(ctx, item.id, "no_content", "no_captions", "no English auto-captions");
    return;
  }
  await storeContent(ctx, item, {
    kind: "transcript", markdown: segmentsToMarkdown(r.segments), segments: r.segments, method: r.provider,
    title: m.title, author: m.channelTitle, publishedAt: m.publishedAt,
    meta: { durationS: m.durationS, channelId: m.channelId, isShort: m.isShort, isLive: m.isLive, description: m.description?.slice(0, 5000) },
  });
}

async function fetchArticle(ctx: Ctx, item: any) {
  const feedHtml: string | undefined = item.meta?.feedHtml;
  const feedMd = feedHtml ? htmlToMarkdown(feedHtml, item.canonical_url) : "";
  let md = "", method = "", paywalled = false, title: string | undefined, author: string | undefined, publishedAt: Date | undefined;

  const truncated = !feedHtml || /(read more|continue reading|keep reading|…|\[\.\.\.\]|subscribe to read)\W*(<\/\w+>\s*)*$/i.test(feedHtml.trim());
  if (feedMd && (textLength(feedMd) > 2500 || (!truncated && textLength(feedMd) > 800))) { md = feedMd; method = "feed"; }
  else {
    try {
      const { text, finalUrl } = await getText(ctx, item.canonical_url);
      const a = extractArticle(text, finalUrl);
      paywalled = a.paywalled; title = a.title; author = a.byline; publishedAt = a.publishedAt;
      if (a.textLength > Math.max(200, textLength(feedMd))) { md = a.markdown; method = "readability"; }
    } catch (e) {
      if (!feedMd) {
        if (e instanceof HttpError && [404, 410].includes(e.status)) { await setItemState(ctx, item.id, "no_content", `http_${e.status}`); return; }
        if (e instanceof HttpError && [403, 429, 503].includes(e.status)) throw new RetryLater(e.message, 3600, `http_${e.status}`);
        throw e;
      }
    }
    if (!md && feedMd) { md = feedMd; method = "feed_excerpt"; }
    if (!md && item.meta?.feedSummary) { md = htmlToMarkdown(item.meta.feedSummary, item.canonical_url); method = "feed_summary"; }
  }
  if (textLength(md) < 200) { await setItemState(ctx, item.id, "no_content", "empty", "no readable text"); return; }
  const img = await storeImages(ctx, item.id, md);
  await storeContent(ctx, item, { kind: method === "readability" || method === "feed" ? "fulltext" : "feed_excerpt", markdown: img.markdown, method, title, author, publishedAt, paywalled });
}

async function fetchItem(ctx: Ctx, { itemId }: { itemId: number }, job: Job) {
  const item = await ctx.db.one("SELECT * FROM items WHERE id=$1 AND deleted_at IS NULL", [itemId]);
  if (!item || !["queued", "fetching", "discovered", "failed"].includes(item.state)) return;
  await setItemState(ctx, itemId, "fetching");
  if (item.type === "video") await fetchVideo(ctx, item, job);
  else await fetchArticle(ctx, item);
}

export async function extractItemJob(ctx: Ctx, { itemId }: { itemId: number }) {
  const item = await ctx.db.one("SELECT * FROM items WHERE id=$1 AND deleted_at IS NULL", [itemId]);
  if (!item) return;
  const content = await ctx.db.one("SELECT * FROM item_content WHERE item_id=$1 ORDER BY version DESC LIMIT 1", [itemId]);
  if (!content) throw new PermanentError("no content", "no_content");
  if (!ctx.config.OPENROUTER_API_KEY) { await setItemState(ctx, itemId, "fetched", "no_llm_key", "OPENROUTER_API_KEY not set"); throw new RetryLater("no key", 3600, "no_llm_key"); }
  await setItemState(ctx, itemId, "extracting");
  let x;
  try { x = await extractItem(ctx, { id: itemId, title: item.title, author: item.author, type: item.type, platform: item.platform, url: item.canonical_url, markdown: content.markdown }); }
  catch (e) {
    if (e instanceof BudgetExceeded) { await setItemState(ctx, itemId, "fetched", "budget", e.message); throw new RetryLater(e.message, 6 * 3600, "budget"); }
    await setItemState(ctx, itemId, "fetched", "extract_error", String(e));
    throw e;
  }
  await ctx.db.tx(async db => {
    const v = await db.one<{ v: number }>("SELECT coalesce(max(version),0)+1 AS v FROM extractions WHERE item_id=$1", [itemId]);
    const ex = await db.one<{ id: number }>(
      "INSERT INTO extractions(item_id, version, model, prompt_version, result, dropped, cost_usd) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [itemId, v!.v, x.model, x.promptVersion, JSON.stringify(x.result), JSON.stringify(x.dropped), x.costUsd]);
    // insights / topics always reflect the latest extraction
    // keep insights users saved or used (marked superseded), replace the rest
    await db.query(`UPDATE insights SET superseded_at=now() WHERE item_id=$1 AND superseded_at IS NULL
                    AND (used_at IS NOT NULL OR id IN (SELECT insight_id FROM collection_insights))`, [itemId]);
    await db.query("DELETE FROM insights WHERE item_id=$1 AND superseded_at IS NULL", [itemId]);
    await db.query("DELETE FROM item_topics WHERE item_id=$1", [itemId]);
    const r = x.result;
    const rows: [string, string, string | null, object, string | null, number | null, number | null][] = [
      ["core", r.core_insight, r.core_action, { summary: r.summary }, null, null, 5],
      ...r.insights.map(i => ["insight", i.text, null, {}, i.evidence_quote, i.timestamp_s, i.actionability] as any),
      ...r.hypotheses.map(h => ["hypothesis", h.statement, null, { how_to_test: h.how_to_test }, h.evidence_quote, null, null] as any),
      ...r.processes.map(p => ["process", p.name, null, { steps: p.steps, when_to_use: p.when_to_use }, p.evidence_quote, null, null] as any),
      ...r.claims.map(c => ["claim", c.text, null, { type: c.type }, c.evidence_quote, null, null] as any),
    ];
    for (const [kind, text, action, detail, quote, ts, act] of rows) {
      await db.query(
        `INSERT INTO insights(item_id, extraction_id, kind, text, action, detail, evidence_quote, timestamp_s, actionability, search)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, to_tsvector('english', $4 || ' ' || coalesce($5,'')))`,
        [itemId, ex!.id, kind, text, action, JSON.stringify(detail), quote, ts == null ? null : Math.round(ts), act]);
    }
    const seen = new Set<string>();
    for (const t of r.topics) {
      if (!t.label || seen.has(t.label)) continue; seen.add(t.label);
      await db.query("INSERT INTO item_topics(item_id, label, weight, extraction_id) VALUES ($1,$2,$3,$4)", [itemId, t.label, t.weight, ex!.id]);
    }
  });
  await setItemState(ctx, itemId, "extracted");
}

/** Bulk add: resolve a source-like line (network) and create the source, or add the item it turned out to be. */
async function resolveInputJob(ctx: Ctx, { input, batchId, userId }: { input: string; batchId: number; userId: number | null }) {
  const r = await resolveInput(ctx, input);
  if ("item" in r) await upsertItem(ctx, r.item, { batchId });
  else await createSource(ctx, input, r.source, userId);
}

export const handlers: Record<JobKind, Handler> = {
  resolve_input: resolveInputJob,
  analyze_source: analyzeSource,
  backfill_source: backfillSource,
  poll_source: pollSource,
  fetch_item: fetchItem,
  extract_item: extractItemJob,
};
