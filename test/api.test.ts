import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDb, fixture, mockFetch } from "./helpers.js";
import { config } from "../src/config.js";
import type { Ctx } from "../src/ctx.js";
import { buildApp } from "../src/api/server.js";
import { drain } from "../src/queue/worker.js";

let ctx: Ctx; let app: ReturnType<typeof buildApp>; let cookie = "";
const req = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: { "content-type": "application/json", cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
  const ct = r.headers.get("content-type") ?? "";
  return { status: r.status, body: ct.includes("json") ? await r.json() : await r.text() };
};

beforeAll(async () => {
  const llm = (body: any) => {
    const x = { core_insight: "Review assumptions monthly.", core_action: "Book a 30 minute assumption review.", summary: "s",
      insights: [{ text: "Monthly review stops bad bets early", evidence_quote: "Teams that adopt a monthly assumption review stop failing initiatives earlier", timestamp_s: null, actionability: 5 }],
      hypotheses: [], processes: [], claims: [], quotes: [], entities: [], relations: [], topics: [{ label: "roadmaps", weight: 1 }] };
    return new Response(JSON.stringify({ model: "m", choices: [{ message: { content: JSON.stringify(x) } }], usage: { cost: 0.002 } }));
  };
  const base = mockFetch({ "cutlefish.substack.com/feed": fixture("substack-feed.xml"), "api/v1/archive": "[]" });
  ctx = { db: await testDb(), exec: async () => ({ stdout: "", stderr: "" }), log: () => {},
    config: { ...config, APP_PASSWORD: "pw", OPENROUTER_API_KEY: "k", ASSETS_DIR: mkdtempSync(join(tmpdir(), "a-")) },
    fetch: (async (u: any, i?: any) => String(u).includes("chat/completions") ? llm(JSON.parse(i.body)) : base(u, i)) as typeof fetch };
  app = buildApp(ctx, "/nonexistent");
});

describe("API", () => {
  it("requires login; first user is admin", async () => {
    expect((await req("GET", "/api/dashboard")).status).toBe(401);
    expect((await req("POST", "/api/login", { password: "bad", email: "a@b.de", name: "A" })).status).toBe(401);
    expect((await req("POST", "/api/login", { password: "pw", email: "a@b.de", name: "Anna" })).status).toBe(200);
    expect((await req("GET", "/api/me")).body.user.role).toBe("admin");
  });

  it("adds a source, backfills, lists items and insights, exports", async () => {
    const add = await req("POST", "/api/sources", { input: "https://cutlefish.substack.com" });
    expect(add.status).toBe(200);
    const sid = add.body.sourceId;
    await drain(ctx);
    const detail = await req("GET", `/api/sources/${sid}`);
    expect(detail.body.source.status).toBe("awaiting_backfill");
    expect(detail.body.analysis.result.itemsInFeed).toBe(1);
    await req("POST", `/api/sources/${sid}/backfill`, { mode: "all" });
    await drain(ctx);

    const list = await req("GET", "/api/sources");
    expect(list.body.sources[0]).toMatchObject({ items_total: 1, status: "active", top_topics: ["roadmaps"] });
    const items = await req("GET", "/api/items?q=roadmap");
    expect(items.body.total).toBe(1);
    expect(items.body.items[0].core_action).toBe("Book a 30 minute assumption review.");
    const ins = await req("GET", "/api/insights?min_actionability=5&kind=insight");
    expect(ins.body.insights).toHaveLength(1);
    const md = await req("GET", `/api/items/${items.body.items[0].id}/export?format=md`);
    expect(md.body).toContain("## Core action");
    expect((await req("GET", `/api/items/${items.body.items[0].id}/export?format=srt`)).status).toBe(404);
    const dash = await req("GET", "/api/dashboard");
    expect(dash.body.cost.spentEur).toBeGreaterThan(0);
    expect(dash.body.insights7).toBe(2);
  });

  it("bulk add preview classifies lines without network and flags library + duplicates", async () => {
    const text = [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtu.be/dQw4w9WgXcQ",
      "https://cutlefish.substack.com/p/beyond-the-roadmap",
      "https://www.youtube.com/@lennyspodcast",
      "not a url",
      "https://some.blog/2026/12/post-title",
    ].join("\n");
    const p = await req("POST", "/api/batches", { text });
    expect(p.body.lines.map((l: any) => l.status)).toEqual(["new", "duplicate_in_list", "in_library", "new", "invalid", "new"]);
    expect(p.body.lines.map((l: any) => l.kind)).toEqual(["video", "video", "article", "source", undefined, "article"]);
    const conf = await req("POST", `/api/batches/${p.body.id}/confirm`, {});
    expect(conf.body).toEqual({ items: 2, sources: 1 });
    expect((await req("POST", `/api/batches/${p.body.id}/confirm`, {})).status).toBe(400);
  });

  it("500-line preview is fast", async () => {
    const text = Array.from({ length: 500 }, (_, i) => `https://blog${i}.test/post/${i}`).join("\n");
    const t = Date.now();
    const p = await req("POST", "/api/batches", { text });
    expect(p.body.lines).toHaveLength(500);
    expect(Date.now() - t).toBeLessThan(5000);
  });

  it("settings: admin can change budget; audit logged", async () => {
    expect((await req("PATCH", "/api/settings", { monthly_budget_eur: 50 })).status).toBe(200);
    expect((await req("GET", "/api/settings")).body.settings.monthly_budget_eur).toBe(50);
    expect((await req("GET", "/api/audit")).body.entries.some((e: any) => e.target_type === "setting")).toBe(true);
  });
});

describe("re-extraction", () => {
  it("keeps insights that are in a collection", async () => {
    const ins = (await req("GET", "/api/insights?kind=insight")).body.insights[0];
    const col = (await req("POST", "/api/collections", { name: "Strategy" })).body;
    await req("POST", `/api/collections/${col.id}/insights`, { insightId: ins.id });
    await req("POST", `/api/items/${ins.item_id}/reextract`, {});
    await drain(ctx);
    const saved = (await req("GET", `/api/insights?collection=${col.id}`)).body.insights;
    expect(saved.map((x: any) => x.id)).toEqual([ins.id]);
    expect(saved[0].superseded_at).not.toBeNull();
    const current = (await req("GET", "/api/insights?kind=insight")).body.insights;
    expect(current).toHaveLength(1);
    expect(current[0].id).not.toBe(ins.id);
  });
});
