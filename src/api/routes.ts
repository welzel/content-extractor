import { Hono } from "hono";
import { z } from "zod";
import type { Ctx } from "../ctx.js";
import { issue, logout, passwordOk, readSession, requireAdmin, requireUser, type Env } from "./auth.js";
import { audit, createSource, resolveInput, setItemState, startBackfill, upsertItem } from "../services.js";
import { enqueue } from "../queue/queue.js";
import { budgetEur, monthSpendEur } from "../llm/openrouter.js";
import { previewLines, confirmBatch } from "./batches.js";
import { exportItem } from "./export.js";

const Mode = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none") }),
  z.object({ mode: z.literal("last"), n: z.number().int().min(1).max(5000) }),
  z.object({ mode: z.literal("since"), since: z.string() }),
  z.object({ mode: z.literal("all") }),
]);
const int = (v: string | undefined, d: number, max = 500) => Math.min(max, Math.max(0, Number.parseInt(v ?? "", 10) || d));
const PENDING = ["discovered", "queued", "fetching", "fetched", "extracting"];

export function api(ctx: Ctx) {
  const app = new Hono<Env>();
  const db = ctx.db;

  // ---------- auth ----------
  app.post("/login", async c => {
    const b = z.object({ password: z.string(), email: z.string().email(), name: z.string().min(1) }).parse(await c.req.json());
    if (!passwordOk(ctx, b.password)) return c.json({ error: "wrong password" }, 401);
    const first = (await db.one<{ n: number }>("SELECT count(*)::int AS n FROM users"))!.n === 0;
    const u = await db.one<{ id: number }>(
      `INSERT INTO users(email, name, role) VALUES (lower($1),$2,$3)
       ON CONFLICT (email) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [b.email, b.name, first ? "admin" : "member"]);
    issue(ctx, c, u!.id);
    return c.json({ ok: true });
  });
  app.post("/logout", c => { logout(c); return c.json({ ok: true }); });
  app.get("/me", async c => {
    const uid = readSession(ctx, c);
    const u = uid ? await db.one("SELECT id, name, email, role FROM users WHERE id=$1", [uid]) : null;
    return c.json({ user: u ?? null });
  });

  app.use("/*", async (c, next) => (c.req.path.endsWith("/login") || c.req.path.endsWith("/me") ? next() : requireUser(ctx)(c, next)));

  // ---------- dashboard ----------
  app.get("/dashboard", async c => {
    const [states, sources, errors24, insights7, spent, budget, recentErrors, jobs] = await Promise.all([
      db.query("SELECT state, count(*)::int AS n FROM items WHERE deleted_at IS NULL GROUP BY state"),
      db.query("SELECT status, count(*)::int AS n FROM sources WHERE deleted_at IS NULL GROUP BY status"),
      db.one("SELECT count(*) FILTER (WHERE NOT ok)::int AS failed, count(*)::int AS total FROM fetch_attempts WHERE at > now() - interval '24 hours'"),
      db.one("SELECT count(*)::int AS n FROM insights WHERE created_at > now() - interval '7 days'"),
      monthSpendEur(ctx), budgetEur(ctx),
      db.query(`SELECT l.item_id, i.title, l.state, l.error_code, l.detail, l.at FROM item_state_log l JOIN items i ON i.id=l.item_id
                WHERE l.state IN ('failed','no_content') OR (l.error_code IS NOT NULL AND l.error_code NOT IN ('filtered')) ORDER BY l.at DESC LIMIT 10`),
      db.query("SELECT kind, status, count(*)::int AS n FROM jobs WHERE status IN ('queued','running') GROUP BY kind, status"),
    ]);
    return c.json({ states, sources, errors24, insights7: insights7!.n, cost: { spentEur: spent, budgetEur: budget }, recentErrors, jobs,
      llmConfigured: !!ctx.config.OPENROUTER_API_KEY });
  });

  // ---------- sources ----------
  app.get("/sources", async c => {
    const q = c.req.query();
    const rows = await db.query(
      `SELECT s.id, s.type, s.platform, s.title, s.url, s.input, s.status, s.sync_enabled, s.last_polled_at, s.next_poll_at, s.last_error, s.filters, s.created_at,
         count(si.item_id)::int AS items_total,
         count(*) FILTER (WHERE i.created_at > now() - interval '7 days')::int AS new_7d,
         count(*) FILTER (WHERE i.state = 'failed')::int AS failed,
         count(*) FILTER (WHERE i.state = ANY($1))::int AS pending,
         round(count(*) FILTER (WHERE i.published_at > now() - interval '90 days') / (90/7.0), 1)::float AS per_week,
         (SELECT coalesce(json_agg(label), '[]') FROM (
            SELECT t.label FROM item_topics t JOIN source_items x ON x.item_id=t.item_id JOIN items ii ON ii.id=t.item_id
            WHERE x.source_id=s.id AND coalesce(ii.published_at, ii.created_at) > now() - interval '90 days'
            GROUP BY t.label ORDER BY sum(t.weight) DESC LIMIT 3) tt) AS top_topics
       FROM sources s LEFT JOIN source_items si ON si.source_id=s.id LEFT JOIN items i ON i.id=si.item_id AND i.deleted_at IS NULL
       WHERE s.deleted_at IS NULL
         AND ($2::text IS NULL OR s.platform=$2) AND ($3::text IS NULL OR s.status=$3)
         AND ($4::boolean IS NOT TRUE OR s.last_error IS NOT NULL OR EXISTS (SELECT 1 FROM source_items y JOIN items z ON z.id=y.item_id WHERE y.source_id=s.id AND z.state='failed'))
       GROUP BY s.id ORDER BY s.created_at DESC`,
      [PENDING, q.platform || null, q.status || null, q.errors === "1"]);
    return c.json({ sources: rows });
  });

  app.post("/sources", async c => {
    const { input } = z.object({ input: z.string().min(3) }).parse(await c.req.json());
    const user = c.get("user");
    try {
      const r = await resolveInput(ctx, input);
      if ("item" in r) {
        const b = await db.one<{ id: number }>("INSERT INTO batches(created_by, lines, status) VALUES ($1,$2,'confirmed') RETURNING id", [user.id, JSON.stringify([{ input, kind: "item" }])]);
        const it = await upsertItem(ctx, r.item, { batchId: b!.id });
        return c.json({ itemId: it.id, existed: !it.isNew });
      }
      const s = await createSource(ctx, input, r.source, user.id);
      return c.json({ sourceId: s.id, existed: s.existed });
    } catch (e) { return c.json({ error: String((e as Error).message ?? e) }, 400); }
  });

  app.get("/sources/:id", async c => {
    const id = Number(c.req.param("id"));
    const s = await db.one("SELECT * FROM sources WHERE id=$1", [id]);
    if (!s) return c.json({ error: "not found" }, 404);
    const [analysis, weekly, topics90, topics365, errors, counts] = await Promise.all([
      db.one("SELECT result, created_at FROM source_analyses WHERE source_id=$1 ORDER BY id DESC LIMIT 1", [id]),
      db.query(`SELECT date_trunc('week', i.published_at)::date AS week, count(*)::int AS n FROM items i JOIN source_items si ON si.item_id=i.id
                WHERE si.source_id=$1 AND i.published_at > now() - interval '12 months' GROUP BY 1 ORDER BY 1`, [id]),
      topicShare(id, 90), topicShare(id, 365),
      db.query(`SELECT l.item_id, i.title, l.state, l.error_code, l.detail, l.at FROM item_state_log l JOIN items i ON i.id=l.item_id JOIN source_items si ON si.item_id=i.id
                WHERE si.source_id=$1 AND l.error_code IS NOT NULL ORDER BY l.at DESC LIMIT 20`, [id]),
      db.query("SELECT i.state, count(*)::int AS n FROM items i JOIN source_items si ON si.item_id=i.id WHERE si.source_id=$1 GROUP BY 1", [id]),
    ]);
    return c.json({ source: s, analysis, weekly, topics90, topics365, errors, counts });
  });
  async function topicShare(sourceId: number, days: number) {
    return db.query(
      `SELECT t.label, round((sum(t.weight) / nullif(sum(sum(t.weight)) OVER (), 0))::numeric, 3)::float AS share
       FROM item_topics t JOIN source_items si ON si.item_id=t.item_id JOIN items i ON i.id=t.item_id
       WHERE si.source_id=$1 AND coalesce(i.published_at, i.created_at) > now() - ($2 || ' days')::interval
       GROUP BY t.label ORDER BY share DESC LIMIT 10`, [sourceId, String(days)]);
  }

  app.patch("/sources/:id", async c => {
    const id = Number(c.req.param("id"));
    const b = z.object({ sync_enabled: z.boolean().optional(), paused: z.boolean().optional(), filters: z.record(z.string(), z.any()).optional(), poll_interval_s: z.number().int().min(300).max(7 * 86400).optional(), title: z.string().optional() }).parse(await c.req.json());
    const before = await db.one("SELECT sync_enabled, status, filters, poll_interval_s, title FROM sources WHERE id=$1", [id]);
    if (!before) return c.json({ error: "not found" }, 404);
    await db.query(
      `UPDATE sources SET sync_enabled=coalesce($2,sync_enabled), filters=coalesce($3,filters), poll_interval_s=coalesce($4,poll_interval_s), title=coalesce($5,title),
         status = CASE WHEN $6::boolean IS TRUE THEN 'paused' WHEN $6::boolean IS FALSE AND status='paused' THEN 'active' ELSE status END,
         next_poll_at = CASE WHEN $6::boolean IS FALSE THEN now() ELSE next_poll_at END WHERE id=$1`,
      [id, b.sync_enabled ?? null, b.filters ? JSON.stringify(b.filters) : null, b.poll_interval_s ?? null, b.title ?? null, b.paused ?? null]);
    await audit(ctx, c.get("user").id, "update", "source", id, before, b);
    return c.json({ ok: true });
  });

  app.delete("/sources/:id", async c => {
    const id = Number(c.req.param("id"));
    await db.query("UPDATE sources SET deleted_at=now(), sync_enabled=false WHERE id=$1", [id]);
    await audit(ctx, c.get("user").id, "delete", "source", id);
    return c.json({ ok: true });
  });

  app.post("/sources/:id/backfill", async c => {
    const id = Number(c.req.param("id"));
    const mode = Mode.parse(await c.req.json());
    await startBackfill(ctx, id, mode, c.get("user").id);
    return c.json({ ok: true });
  });
  app.post("/sources/:id/reanalyze", async c => {
    const id = Number(c.req.param("id"));
    await enqueue(db, "analyze_source", { sourceId: id }, { dedupeKey: `analyze:${id}` });
    return c.json({ ok: true });
  });
  app.post("/sources/:id/poll", async c => {
    const id = Number(c.req.param("id"));
    await enqueue(db, "poll_source", { sourceId: id }, { dedupeKey: `poll:${id}`, maxAttempts: 1 });
    return c.json({ ok: true });
  });
  app.post("/sources/:id/retry-failed", async c => {
    const id = Number(c.req.param("id"));
    const ids = await db.query<{ id: number }>("SELECT i.id FROM items i JOIN source_items si ON si.item_id=i.id WHERE si.source_id=$1 AND i.state='failed'", [id]);
    for (const { id: itemId } of ids) await retryItem(itemId);
    return c.json({ retried: ids.length });
  });
  app.post("/sources/:id/reextract", async c => {
    const id = Number(c.req.param("id"));
    const ids = await db.query<{ id: number }>("SELECT i.id FROM items i JOIN source_items si ON si.item_id=i.id WHERE si.source_id=$1 AND i.state IN ('extracted','fetched')", [id]);
    for (const { id: itemId } of ids) await enqueue(db, "extract_item", { itemId }, { dedupeKey: `extract:${itemId}`, maxAttempts: 4 });
    await audit(ctx, c.get("user").id, "reextract", "source", id, null, { items: ids.length });
    return c.json({ queued: ids.length });
  });

  async function retryItem(itemId: number) {
    await setItemState(ctx, itemId, "queued", null, "manual retry");
    await enqueue(db, "fetch_item", { itemId }, { dedupeKey: `fetch:${itemId}`, maxAttempts: 6 });
  }

  // ---------- bulk add ----------
  app.post("/batches", async c => {
    const { text } = z.object({ text: z.string() }).parse(await c.req.json());
    const lines = await previewLines(ctx, text);
    const b = await db.one<{ id: number }>("INSERT INTO batches(created_by, lines) VALUES ($1,$2) RETURNING id", [c.get("user").id, JSON.stringify(lines)]);
    return c.json({ id: b!.id, lines });
  });
  app.post("/batches/:id/confirm", async c => {
    const r = await confirmBatch(ctx, Number(c.req.param("id")), c.get("user").id);
    return r ? c.json(r) : c.json({ error: "not found or already confirmed" }, 400);
  });
  app.get("/batches/:id", async c => {
    const id = Number(c.req.param("id"));
    const b = await db.one("SELECT * FROM batches WHERE id=$1", [id]);
    if (!b) return c.json({ error: "not found" }, 404);
    const items = await db.query("SELECT i.id, i.title, i.canonical_url, i.state, i.last_error FROM items i JOIN source_items si ON si.item_id=i.id WHERE si.batch_id=$1 ORDER BY i.id", [id]);
    return c.json({ batch: b, items });
  });
  app.post("/batches/:id/retry", async c => {
    const ids = await db.query<{ id: number }>("SELECT i.id FROM items i JOIN source_items si ON si.item_id=i.id WHERE si.batch_id=$1 AND i.state='failed'", [Number(c.req.param("id"))]);
    for (const { id } of ids) await retryItem(id);
    return c.json({ retried: ids.length });
  });

  // ---------- items ----------
  app.get("/items", async c => {
    const q = c.req.query();
    const rows = await db.query(
      `SELECT i.id, i.type, i.platform, i.title, i.author, i.canonical_url, i.published_at, i.state, i.paywalled, i.last_error, i.created_at,
         (SELECT text FROM insights x WHERE x.item_id=i.id AND x.kind='core' AND x.superseded_at IS NULL LIMIT 1) AS core_insight,
         (SELECT action FROM insights x WHERE x.item_id=i.id AND x.kind='core' AND x.superseded_at IS NULL LIMIT 1) AS core_action,
         (SELECT coalesce(json_agg(label ORDER BY weight DESC), '[]') FROM item_topics t WHERE t.item_id=i.id) AS topics,
         count(*) OVER()::int AS total
       FROM items i
       WHERE i.deleted_at IS NULL
         AND ($1::int IS NULL OR EXISTS (SELECT 1 FROM source_items si WHERE si.item_id=i.id AND si.source_id=$1))
         AND ($2::text IS NULL OR i.type=$2) AND ($3::text IS NULL OR i.platform=$3) AND ($4::text IS NULL OR i.state=$4)
         AND ($5::text IS NULL OR i.search @@ websearch_to_tsquery('english', $5))
         AND ($6::text IS NULL OR EXISTS (SELECT 1 FROM item_tags it JOIN tags t ON t.id=it.tag_id WHERE it.item_id=i.id AND t.name=$6))
         AND ($7::text IS NULL OR EXISTS (SELECT 1 FROM item_topics t WHERE t.item_id=i.id AND t.label=$7))
         AND ($8::timestamptz IS NULL OR coalesce(i.published_at, i.created_at) >= $8) AND ($9::timestamptz IS NULL OR coalesce(i.published_at, i.created_at) <= $9)
       ORDER BY coalesce(i.published_at, i.created_at) DESC, i.id DESC LIMIT $10 OFFSET $11`,
      [q.source ? Number(q.source) : null, q.type || null, q.platform || null, q.state || null, q.q || null, q.tag || null, q.topic || null, q.from || null, q.to || null, int(q.limit, 50), int(q.offset, 0, 1e9)]);
    return c.json({ items: rows, total: rows[0]?.total ?? 0 });
  });

  app.get("/items/:id", async c => {
    const id = Number(c.req.param("id"));
    const item = await db.one("SELECT id, type, platform, external_id, canonical_url, title, author, published_at, state, paywalled, meta - 'feedHtml' - 'feedSummary' AS meta, last_error, created_at FROM items WHERE id=$1", [id]);
    if (!item) return c.json({ error: "not found" }, 404);
    const [content, extraction, insights, topics, sources, tags, log, attempts] = await Promise.all([
      db.one("SELECT version, kind, markdown, segments, method, fetched_at FROM item_content WHERE item_id=$1 ORDER BY version DESC LIMIT 1", [id]),
      db.one("SELECT id, version, model, prompt_version, result, dropped, cost_usd, created_at FROM extractions WHERE item_id=$1 ORDER BY version DESC LIMIT 1", [id]),
      db.query("SELECT id, kind, text, action, detail, evidence_quote, timestamp_s, actionability, used_at FROM insights WHERE item_id=$1 AND superseded_at IS NULL ORDER BY id", [id]),
      db.query("SELECT label, weight FROM item_topics WHERE item_id=$1 ORDER BY weight DESC", [id]),
      db.query("SELECT s.id, s.title, s.platform FROM sources s JOIN source_items si ON si.source_id=s.id WHERE si.item_id=$1", [id]),
      db.query("SELECT t.name FROM tags t JOIN item_tags it ON it.tag_id=t.id WHERE it.item_id=$1 ORDER BY t.name", [id]),
      db.query("SELECT state, error_code, detail, at FROM item_state_log WHERE item_id=$1 ORDER BY at DESC LIMIT 20", [id]),
      db.query("SELECT provider, ok, error_code, at FROM fetch_attempts WHERE item_id=$1 ORDER BY at DESC LIMIT 10", [id]),
    ]);
    return c.json({ item, content, extraction, insights, topics, sources, tags: tags.map(t => t.name), log, attempts });
  });

  app.get("/items/:id/export", async c => {
    const r = await exportItem(ctx, Number(c.req.param("id")), c.req.query("format") ?? "md", c.req.query("timestamps") !== "0");
    if (!r) return c.json({ error: "not found or format not available" }, 404);
    c.header("content-type", r.type);
    c.header("content-disposition", `attachment; filename="${r.filename}"`);
    return c.body(r.body);
  });
  app.post("/items/:id/retry", async c => { await retryItem(Number(c.req.param("id"))); return c.json({ ok: true }); });
  app.post("/items/:id/reextract", async c => {
    const itemId = Number(c.req.param("id"));
    await enqueue(db, "extract_item", { itemId }, { dedupeKey: `extract:${itemId}`, maxAttempts: 4 });
    await audit(ctx, c.get("user").id, "reextract", "item", itemId);
    return c.json({ ok: true });
  });
  app.post("/items/:id/tags", async c => {
    const { name } = z.object({ name: z.string().min(1).max(50) }).parse(await c.req.json());
    const t = await db.one<{ id: number }>("INSERT INTO tags(name) VALUES (lower(trim($1))) ON CONFLICT (name) DO UPDATE SET name=EXCLUDED.name RETURNING id", [name]);
    await db.query("INSERT INTO item_tags(item_id, tag_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [Number(c.req.param("id")), t!.id]);
    return c.json({ ok: true });
  });
  app.delete("/items/:id/tags/:name", async c => {
    await db.query("DELETE FROM item_tags WHERE item_id=$1 AND tag_id=(SELECT id FROM tags WHERE name=$2)", [Number(c.req.param("id")), c.req.param("name")]);
    return c.json({ ok: true });
  });
  app.get("/tags", async c => c.json({ tags: await db.query("SELECT t.name, count(it.item_id)::int AS n FROM tags t LEFT JOIN item_tags it ON it.tag_id=t.id GROUP BY t.name ORDER BY n DESC") }));
  app.get("/topics", async c => c.json({ topics: await db.query(
    `SELECT label, count(*)::int AS items, round(sum(weight)::numeric, 2)::float AS weight FROM item_topics GROUP BY label ORDER BY weight DESC LIMIT $1`, [int(c.req.query("limit"), 100)]) }));

  // ---------- insights ----------
  app.get("/insights", async c => {
    const q = c.req.query();
    const rows = await db.query(
      `SELECT x.id, x.kind, x.text, x.action, x.detail, x.evidence_quote, x.timestamp_s, x.actionability, x.used_at, x.created_at, x.superseded_at,
         i.id AS item_id, i.title AS item_title, i.platform, i.type, i.canonical_url, i.author, coalesce(i.published_at, i.created_at) AS published_at,
         (SELECT coalesce(json_agg(label ORDER BY weight DESC), '[]') FROM item_topics t WHERE t.item_id=i.id) AS topics,
         count(*) OVER()::int AS total
       FROM insights x JOIN items i ON i.id=x.item_id
       WHERE i.deleted_at IS NULL AND (x.superseded_at IS NULL OR $7::int IS NOT NULL)
         AND ($1::text IS NULL OR x.kind=$1) AND ($2::int IS NULL OR coalesce(x.actionability, 0) >= $2)
         AND ($3::text IS NULL OR x.search @@ websearch_to_tsquery('english', $3))
         AND ($4::text IS NULL OR EXISTS (SELECT 1 FROM item_topics t WHERE t.item_id=i.id AND t.label=$4))
         AND ($5::boolean IS NULL OR (x.used_at IS NOT NULL) = $5)
         AND ($6::int IS NULL OR EXISTS (SELECT 1 FROM source_items si WHERE si.item_id=i.id AND si.source_id=$6))
         AND ($7::int IS NULL OR EXISTS (SELECT 1 FROM collection_insights ci WHERE ci.insight_id=x.id AND ci.collection_id=$7))
       ORDER BY coalesce(i.published_at, i.created_at) DESC, x.id LIMIT $8 OFFSET $9`,
      [q.kind || null, q.min_actionability ? Number(q.min_actionability) : null, q.q || null, q.topic || null,
       q.used === "1" ? true : q.used === "0" ? false : null, q.source ? Number(q.source) : null, q.collection ? Number(q.collection) : null,
       int(q.limit, 50), int(q.offset, 0, 1e9)]);
    return c.json({ insights: rows, total: rows[0]?.total ?? 0 });
  });
  app.post("/insights/:id/used", async c => {
    await db.query("UPDATE insights SET used_at = CASE WHEN used_at IS NULL THEN now() END WHERE id=$1", [Number(c.req.param("id"))]);
    return c.json({ ok: true });
  });

  // ---------- collections ----------
  app.get("/collections", async c => c.json({ collections: await db.query(
    "SELECT c.id, c.name, c.created_at, count(ci.insight_id)::int AS n FROM collections c LEFT JOIN collection_insights ci ON ci.collection_id=c.id GROUP BY c.id ORDER BY c.name") }));
  app.post("/collections", async c => {
    const { name } = z.object({ name: z.string().min(1) }).parse(await c.req.json());
    const r = await db.one("INSERT INTO collections(name, created_by) VALUES ($1,$2) RETURNING id", [name, c.get("user").id]);
    return c.json(r);
  });
  app.post("/collections/:id/insights", async c => {
    const { insightId } = z.object({ insightId: z.number().int() }).parse(await c.req.json());
    await db.query("INSERT INTO collection_insights(collection_id, insight_id, added_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [Number(c.req.param("id")), insightId, c.get("user").id]);
    return c.json({ ok: true });
  });
  app.delete("/collections/:id/insights/:iid", async c => {
    await db.query("DELETE FROM collection_insights WHERE collection_id=$1 AND insight_id=$2", [Number(c.req.param("id")), Number(c.req.param("iid"))]);
    return c.json({ ok: true });
  });
  app.delete("/collections/:id", async c => {
    const id = Number(c.req.param("id"));
    await db.query("DELETE FROM collection_insights WHERE collection_id=$1", [id]);
    await db.query("DELETE FROM collections WHERE id=$1", [id]);
    return c.json({ ok: true });
  });

  // ---------- admin ----------
  app.get("/settings", async c => {
    const rows = await db.query<{ key: string; value: unknown }>("SELECT key, value FROM settings");
    const s = Object.fromEntries(rows.map(r => [r.key, r.value]));
    return c.json({ settings: { monthly_budget_eur: s.monthly_budget_eur ?? ctx.config.MONTHLY_BUDGET_EUR, extraction_model: s.extraction_model ?? ctx.config.EXTRACTION_MODEL },
      env: { openrouter: !!ctx.config.OPENROUTER_API_KEY, youtubeApi: !!ctx.config.YOUTUBE_API_KEY } });
  });
  app.patch("/settings", requireAdmin, async c => {
    const b = z.object({ monthly_budget_eur: z.number().min(0).optional(), extraction_model: z.string().min(3).optional() }).parse(await c.req.json());
    for (const [k, v] of Object.entries(b)) {
      if (v === undefined) continue;
      const before = await db.one("SELECT value FROM settings WHERE key=$1", [k]);
      await db.query("INSERT INTO settings(key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [k, JSON.stringify(v)]);
      await audit(ctx, c.get("user").id, "update", "setting", k, before?.value, v);
    }
    return c.json({ ok: true });
  });
  app.get("/users", async c => c.json({ users: await db.query("SELECT id, name, email, role, created_at FROM users ORDER BY id") }));
  app.patch("/users/:id", requireAdmin, async c => {
    const { role } = z.object({ role: z.enum(["admin", "member"]) }).parse(await c.req.json());
    await db.query("UPDATE users SET role=$2 WHERE id=$1", [Number(c.req.param("id")), role]);
    await audit(ctx, c.get("user").id, "role", "user", c.req.param("id"), null, role);
    return c.json({ ok: true });
  });
  app.get("/jobs", async c => c.json({
    counts: await db.query("SELECT kind, status, count(*)::int AS n FROM jobs GROUP BY kind, status ORDER BY kind, status"),
    dead: await db.query("SELECT id, kind, payload, attempts, last_error, finished_at FROM jobs WHERE status='dead' ORDER BY finished_at DESC LIMIT 20"),
    providers: await db.query("SELECT provider, count(*) FILTER (WHERE ok)::int AS ok, count(*)::int AS total FROM fetch_attempts WHERE at > now() - interval '7 days' GROUP BY provider"),
    usage: await db.query("SELECT date_trunc('day', at)::date AS day, purpose, round(sum(cost_usd)::numeric, 4)::float AS usd, count(*)::int AS calls FROM usage_ledger WHERE at > now() - interval '30 days' GROUP BY 1, 2 ORDER BY 1 DESC"),
  }));
  app.get("/audit", async c => c.json({ entries: await db.query(
    "SELECT a.id, u.name, a.action, a.target_type, a.target_id, a.before, a.after, a.at FROM audit_log a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 200") }));

  app.onError((e, c) => {
    if (e instanceof z.ZodError) return c.json({ error: "invalid input", issues: e.issues }, 400);
    ctx.log("api error", { path: c.req.path, error: String(e) });
    return c.json({ error: String(e) }, 500);
  });
  return app;
}
