import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDb, fixture, mockFetch } from "./helpers.js";
import type { Ctx, Exec } from "../src/ctx.js";
import type { Db } from "../src/db/index.js";
import { config } from "../src/config.js";
import { createSource, resolveInput, startBackfill, upsertItem } from "../src/services.js";
import { drain, schedulePolls } from "../src/queue/worker.js";

const CH = "UCabcdefghijklmnopqrstuv";

/** LLM fake: returns an extraction whose quotes come from the content it was sent. */
function fakeLlm(body: any) {
  const content: string = body.messages[1].content;
  const isVideo = content.includes("opportunity solution trees");
  const quote = isVideo ? "the biggest mistake teams make is starting with solutions instead of the desired outcome"
                        : "Teams that adopt a monthly assumption review stop failing initiatives earlier";
  const x = {
    core_insight: isVideo ? "Start from outcomes, not solutions." : "Review assumptions monthly, not delivery dates.",
    core_action: isVideo ? "Map opportunities before comparing three solutions each." : "Schedule a 30 minute monthly assumption review.",
    summary: "s",
    insights: [
      { text: "real", evidence_quote: quote, timestamp_s: isVideo ? 4 : null, actionability: 5 },
      { text: "invented", evidence_quote: "this sentence does not appear anywhere in the content at all", timestamp_s: null, actionability: 3 },
    ],
    hypotheses: [], processes: [], claims: [], quotes: [],
    entities: isVideo ? [] : [{ name: "Amplitude", type: "org", subtype: "company", role: "mentioned", evidence_quote: "When I worked with Amplitude customers" }],
    relations: [], topics: [{ label: "Roadmaps", weight: 0.6 }, { label: "product discovery", weight: 0.4 }],
  };
  return new Response(JSON.stringify({ model: "test/model", choices: [{ message: { content: JSON.stringify(x) } }], usage: { prompt_tokens: 1000, completion_tokens: 200, cost: 0.001 } }), { status: 200 });
}

const fakeYtdlp: Exec = async (_cmd, args) => {
  if (args.includes("--flat-playlist")) {
    return { stdout: JSON.stringify({ channel: "Product Talks", entries: [
      { id: "AAAAAAAAAAA", title: "Opportunity solution trees in practice" },
      { id: "BBBBBBBBBBB", title: "Quick tip" },
      { id: "CCCCCCCCCCC", title: "Old talk" }] }), stderr: "" };
  }
  const out = args[args.indexOf("-o") + 1];
  const dir = out.slice(0, out.lastIndexOf("/"));
  const id = args[args.length - 1].split("v=")[1];
  const short = id === "BBBBBBBBBBB";
  writeFileSync(join(dir, `${id}.info.json`), JSON.stringify({ id, title: short ? "Quick tip" : "Opportunity solution trees in practice", channel: "Product Talks", channel_id: CH, upload_date: "20261201", duration: short ? 40 : 1800, live_status: "not_live" }));
  if (id !== "CCCCCCCCCCC") writeFileSync(join(dir, `${id}.en.json3`), fixture("yt-json3.json"));
  return { stdout: "", stderr: "" };
};

let db: Db; let ctx: Ctx;
beforeEach(async () => {
  db = await testDb();
  ctx = {
    db, exec: fakeYtdlp, log: () => {},
    config: { ...config, OPENROUTER_API_KEY: "test", ASSETS_DIR: mkdtempSync(join(tmpdir(), "assets-")), YOUTUBE_API_KEY: undefined },
    fetch: mockFetch({
      "feeds/videos.xml": fixture("yt-channel-feed.xml"),
      "cutlefish.substack.com/feed": fixture("substack-feed.xml"),
      "cutlefish.substack.com/api/v1/archive": "[]",
      "chart.png": () => new Response(new Uint8Array(2000), { headers: { "content-type": "image/png" } }),
      "openrouter.ai/api/v1/chat/completions": () => "unused",
    }),
  };
  // the chat endpoint needs the request body: wrap fetch
  const base = ctx.fetch;
  ctx.fetch = (async (url: any, init?: any) => String(url).includes("chat/completions") ? fakeLlm(JSON.parse(init.body)) : base(url, init)) as typeof fetch;
});

describe("YouTube channel end to end", () => {
  it("resolve, analyze, backfill, fetch transcript, extract, filter shorts, no captions", async () => {
    const r = await resolveInput(ctx, `https://www.youtube.com/channel/${CH}`);
    expect("source" in r).toBe(true);
    const { id } = await createSource(ctx, "x", (r as any).source, null);
    await drain(ctx);
    const a = await db.one("SELECT result FROM source_analyses WHERE source_id=$1", [id]);
    expect(a.result.itemsAvailable).toBe(3);
    expect(a.result.backfill.possible).toBe("yes");

    await db.query("UPDATE sources SET filters='{\"excludeShorts\":true}' WHERE id=$1", [id]);
    await startBackfill(ctx, id, { mode: "all" }, null);
    await drain(ctx);

    const items = await db.query("SELECT external_id, state FROM items ORDER BY external_id");
    expect(items).toEqual([
      { external_id: "AAAAAAAAAAA", state: "extracted" },
      { external_id: "BBBBBBBBBBB", state: "skipped" },
      { external_id: "CCCCCCCCCCC", state: "no_content" },   // published 2026-12-01: older than 48 h -> no retries
    ]);
    const ins = await db.query("SELECT kind, text, timestamp_s FROM insights ORDER BY id");
    expect(ins.map(i => i.kind)).toEqual(["core", "insight"]);     // invented quote dropped
    expect(ins[1].timestamp_s).toBe(4);
    const content = await db.one("SELECT markdown, method FROM item_content");
    expect(content.markdown).toMatch(/^\[0:00\] welcome back/);
    expect(content.method).toBe("yt-dlp");
    const spend = await db.one("SELECT sum(cost_usd)::float AS s FROM usage_ledger");
    expect(spend.s).toBeCloseTo(0.001);

    // polling: source due, feed has known items only -> nothing new
    await schedulePolls(ctx);
    await drain(ctx);
    expect((await db.one("SELECT count(*)::int AS n FROM items")).n).toBe(3);
  });
});

describe("Substack end to end", () => {
  it("uses full feed content, stores images, keeps only quoted evidence, topics lowercased", async () => {
    const r = await resolveInput(ctx, "https://cutlefish.substack.com/");
    const s = (r as any).source;
    expect(s.platform).toBe("substack");
    expect(s.canonicalRef).toBe("https://cutlefish.substack.com/feed");
    const { id } = await createSource(ctx, "x", s, null);
    await drain(ctx);
    await startBackfill(ctx, id, { mode: "all" }, null);
    await drain(ctx);
    const item = await db.one("SELECT * FROM items");
    expect(item.external_id).toBe("https://cutlefish.substack.com/p/beyond-the-roadmap");   // utm stripped
    expect(item.state).toBe("extracted");
    const c = await db.one("SELECT markdown, method FROM item_content");
    expect(c.method).toBe("feed");
    expect(c.markdown).toContain(`/assets/${item.id}/`);
    const topics = await db.query("SELECT label FROM item_topics ORDER BY label");
    expect(topics.map(t => t.label)).toEqual(["product discovery", "roadmaps"]);
    const ex = await db.one("SELECT result, dropped FROM extractions");
    expect(ex.result.entities[0].name).toBe("Amplitude");
    expect(ex.dropped).toHaveLength(1);
  });
});

describe("dedupe and budget", () => {
  it("does not re-fetch a known item; budget stop delays extraction", async () => {
    const ref = { type: "article" as const, platform: "blog" as const, externalId: "https://x.test/a", url: "https://x.test/a" };
    const a = await upsertItem(ctx, ref, {});
    const b = await upsertItem(ctx, ref, {});
    expect(a.id).toBe(b.id); expect(b.isNew).toBe(false);
    expect((await db.one("SELECT count(*)::int AS n FROM jobs WHERE kind='fetch_item'")).n).toBe(1);

    await db.query("INSERT INTO settings(key, value) VALUES ('monthly_budget_eur', '0')");
    const r = await resolveInput(ctx, "https://cutlefish.substack.com/");
    const { id } = await createSource(ctx, "x", (r as any).source, null);
    await drain(ctx); await startBackfill(ctx, id, { mode: "all" }, null); await drain(ctx);
    const it2 = await db.one("SELECT state, last_error FROM items WHERE external_id LIKE '%beyond%'");
    expect(it2.state).toBe("fetched");
    expect(it2.last_error).toMatch(/budget/i);
  });
});
