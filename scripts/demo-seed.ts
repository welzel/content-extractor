/**
 * Demo data for a UI smoke test without network or API keys.
 * Uses test fixtures and a fake LLM. Run against an empty PGlite dir only:
 *   DATABASE_URL=pglite:./data/demo npx tsx scripts/demo-seed.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../src/config.js";
import { openDb, migrate } from "../src/db/index.js";
import type { Ctx, Exec } from "../src/ctx.js";
import { createSource, resolveInput, startBackfill } from "../src/services.js";
import { drain } from "../src/queue/worker.js";

const fx = (n: string) => readFileSync(join("test/fixtures", n), "utf8");
const db = await openDb(config.DATABASE_URL);
await migrate(db);

const llm = (body: any) => {
  const c: string = body.messages[1].content;
  const video = c.includes("opportunity solution trees");
  const x = video ? {
    core_insight: "Teams fail with discovery when they start from solutions instead of the desired outcome.",
    core_action: "Map the opportunities for your top outcome and compare three solutions for each before building.",
    summary: "A walkthrough of opportunity solution trees: start from the outcome, map opportunities, compare several solutions, and keep the tree current with weekly interviews.",
    insights: [
      { text: "Starting with solutions is the most common discovery mistake.", evidence_quote: "the biggest mistake teams make is starting with solutions instead of the desired outcome", timestamp_s: 4, actionability: 4 },
      { text: "Compare at least three solutions per opportunity to avoid anchoring.", evidence_quote: "compare at least three solutions for each one", timestamp_s: 9, actionability: 5 },
      { text: "Weekly customer interviews keep the tree current.", evidence_quote: "interview one customer every week and the tree stays current", timestamp_s: 70, actionability: 5 }],
    hypotheses: [], processes: [{ name: "Opportunity solution tree", steps: ["Set the outcome", "Map opportunities", "Compare three solutions each", "Interview weekly"], when_to_use: "Continuous discovery", evidence_quote: "so map the opportunities first and then compare at least three solutions" }],
    claims: [], quotes: [], entities: [], relations: [], topics: [{ label: "product discovery", weight: 0.7 }, { label: "customer interviews", weight: 0.3 }],
  } : {
    core_insight: "A roadmap works better as a set of bets with explicit assumptions than as a promise of dates.",
    core_action: "Pick your three biggest initiatives, write the key assumption behind each, and book a 30 minute monthly review.",
    summary: "Roadmaps turn into date promises. Making bets and assumptions visible and reviewing them monthly helps teams stop bad initiatives earlier.",
    insights: [{ text: "A monthly assumption review stops failing initiatives earlier.", evidence_quote: "Teams that adopt a monthly assumption review stop failing initiatives earlier", timestamp_s: null, actionability: 5 }],
    hypotheses: [{ statement: "Reviewing assumptions instead of status frees capacity within two cycles.", evidence_quote: "often within one or two cycles, which frees capacity for the bets that matter", how_to_test: "Track initiatives stopped per quarter before and after introducing the review." }],
    processes: [], claims: [{ text: "Leaders asking for certainty turn dates into strategy.", type: "opinion", evidence_quote: "leaders ask for certainty, teams respond with dates, and the dates become the strategy" }],
    quotes: [], entities: [{ name: "Amplitude", type: "org", subtype: "company", role: "mentioned", evidence_quote: "When I worked with Amplitude customers" }],
    relations: [], topics: [{ label: "roadmaps", weight: 0.6 }, { label: "product strategy", weight: 0.4 }],
  };
  return new Response(JSON.stringify({ model: "demo/fake-model", choices: [{ message: { content: JSON.stringify(x) } }], usage: { prompt_tokens: 3000, completion_tokens: 600, cost: 0.0012 } }));
};

const exec: Exec = async (_c, args) => {
  if (args.includes("--flat-playlist")) return { stdout: JSON.stringify({ entries: [{ id: "AAAAAAAAAAA", title: "Opportunity solution trees in practice" }, { id: "BBBBBBBBBBB", title: "Quick tip" }] }), stderr: "" };
  const out = args[args.indexOf("-o") + 1]; const dir = out.slice(0, out.lastIndexOf("/")); const id = args[args.length - 1].split("v=")[1];
  writeFileSync(join(dir, `${id}.info.json`), JSON.stringify({ id, title: id === "AAAAAAAAAAA" ? "Opportunity solution trees in practice" : "Quick tip", channel: "Product Talks", channel_id: "UCabcdefghijklmnopqrstuv", upload_date: "20261201", duration: id === "AAAAAAAAAAA" ? 1800 : 40 }));
  writeFileSync(join(dir, `${id}.en.json3`), fx("yt-json3.json"));
  return { stdout: "", stderr: "" };
};

const routes: Record<string, string> = { "feeds/videos.xml": fx("yt-channel-feed.xml"), "substack.com/feed": fx("substack-feed.xml"), "api/v1/archive": "[]" };
const fakeFetch = (async (u: any, i?: any) => {
  const url = String(u);
  if (url.includes("chat/completions")) return llm(JSON.parse(i.body));
  const k = Object.keys(routes).find(r => url.includes(r));
  return k ? new Response(routes[k], { headers: { "content-type": "application/xml" } }) : new Response("", { status: 404 });
}) as typeof fetch;

const ctx: Ctx = { db, config: { ...config, OPENROUTER_API_KEY: "demo" }, fetch: fakeFetch, exec, log: () => {} };
for (const url of ["https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv", "https://cutlefish.substack.com"]) {
  const r = await resolveInput(ctx, url);
  if ("source" in r) { const { id } = await createSource(ctx, url, r.source, null); await drain(ctx); await startBackfill(ctx, id, { mode: "all" }, null); }
}
await drain(ctx);
// make demo sources look healthy, stop them from polling real URLs
await db.query("UPDATE sources SET sync_enabled=false, last_polled_at=now()");
console.log(await db.query("SELECT state, count(*)::int FROM items GROUP BY 1"));
await db.close();
