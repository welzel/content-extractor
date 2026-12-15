import type { Ctx } from "./ctx.js";
import { enqueue } from "./queue/queue.js";
import { connectorFor } from "./connectors/index.js";
import type { BackfillMode, ItemRef, ResolvedSource } from "./connectors/types.js";

export async function audit(ctx: Ctx, userId: number | null, action: string, targetType: string, targetId: unknown, before?: unknown, after?: unknown) {
  await ctx.db.query("INSERT INTO audit_log(user_id, action, target_type, target_id, before, after) VALUES ($1,$2,$3,$4,$5,$6)",
    [userId, action, targetType, targetId == null ? null : String(targetId), before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null]);
}

export async function setItemState(ctx: Ctx, itemId: number, state: string, errorCode?: string | null, detail?: string | null) {
  await ctx.db.query("UPDATE items SET state=$2, last_error=$3, updated_at=now() WHERE id=$1", [itemId, state, detail ?? errorCode ?? null]);
  await ctx.db.query("INSERT INTO item_state_log(item_id, state, error_code, detail) VALUES ($1,$2,$3,$4)", [itemId, state, errorCode ?? null, detail?.slice(0, 1000) ?? null]);
}

/** Insert or find an item; link it to a source or batch; queue fetch for new items. */
export async function upsertItem(ctx: Ctx, ref: ItemRef, link: { sourceId?: number; batchId?: number }) {
  const meta: Record<string, unknown> = {};
  if (ref.feedContentHtml) meta.feedHtml = ref.feedContentHtml.slice(0, 500_000);
  if (ref.feedSummaryHtml) meta.feedSummary = ref.feedSummaryHtml.slice(0, 50_000);
  const row = await ctx.db.one<{ id: number; inserted: boolean; state: string }>(
    `INSERT INTO items(type, platform, external_id, canonical_url, title, author, published_at, meta)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (type, external_id) DO UPDATE SET
       title = coalesce(items.title, EXCLUDED.title),
       author = coalesce(items.author, EXCLUDED.author),
       published_at = coalesce(items.published_at, EXCLUDED.published_at),
       meta = EXCLUDED.meta || items.meta
     RETURNING id, (xmax = 0) AS inserted, state`,
    [ref.type, ref.platform, ref.externalId, ref.url, ref.title ?? null, ref.author ?? null, ref.publishedAt ?? null, JSON.stringify(meta)]);
  const id = row!.id;
  await ctx.db.query(
    "INSERT INTO source_items(source_id, batch_id, item_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
    [link.sourceId ?? null, link.batchId ?? null, id]);
  if (row!.state === "discovered") {
    await setItemState(ctx, id, "queued");
    await enqueue(ctx.db, "fetch_item", { itemId: id }, { dedupeKey: `fetch:${id}`, maxAttempts: 6 });
  }
  return { id, isNew: row!.inserted };
}

/** Insert or reuse a source after resolve; queue analysis. */
export async function createSource(ctx: Ctx, input: string, s: ResolvedSource, userId: number | null) {
  const existing = await ctx.db.one<{ id: number }>("SELECT id FROM sources WHERE type=$1 AND canonical_ref=$2 AND deleted_at IS NULL", [s.type, s.canonicalRef]);
  if (existing) return { id: existing.id, existed: true };
  const row = await ctx.db.one<{ id: number }>(
    `INSERT INTO sources(type, platform, canonical_ref, input, title, url, poll_interval_s, status, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'analyzing',$8) RETURNING id`,
    [s.type, s.platform, s.canonicalRef, input, s.title ?? null, s.url, s.pollIntervalS, userId]);
  await enqueue(ctx.db, "analyze_source", { sourceId: row!.id }, { dedupeKey: `analyze:${row!.id}` });
  await audit(ctx, userId, "create", "source", row!.id, null, s);
  return { id: row!.id, existed: false };
}

/** Resolve one input (URL) to a source or an item. Used by "add source" and bulk add. */
export async function resolveInput(ctx: Ctx, input: string) {
  const c = connectorFor(input);
  if (!c) throw new Error("Unsupported input");
  return c.resolve(ctx, input.trim());
}

export async function startBackfill(ctx: Ctx, sourceId: number, mode: BackfillMode, userId: number | null) {
  await ctx.db.query(
    "UPDATE sources SET backfill_mode=$2, status=CASE WHEN status IN ('awaiting_backfill','analyzing') THEN 'active' ELSE status END, next_poll_at=coalesce(next_poll_at, now()) WHERE id=$1",
    [sourceId, JSON.stringify(mode)]);
  if (mode.mode !== "none") await enqueue(ctx.db, "backfill_source", { sourceId, mode }, { dedupeKey: `backfill:${sourceId}` });
  await audit(ctx, userId, "backfill", "source", sourceId, null, mode);
}

export const rowToSource = (r: any): ResolvedSource => ({
  type: r.type, platform: r.platform, canonicalRef: r.canonical_ref, title: r.title ?? undefined, url: r.url, pollIntervalS: r.poll_interval_s,
});
