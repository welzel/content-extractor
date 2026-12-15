import { serve } from "@hono/node-server";
import { mkdirSync } from "node:fs";
import { config } from "./config.js";
import { jsonLog, realExec, type Ctx } from "./ctx.js";
import { migrate, openDb } from "./db/index.js";
import { buildApp } from "./api/server.js";
import { startWorker } from "./queue/worker.js";

const db = await openDb(config.DATABASE_URL);
await migrate(db);
mkdirSync(config.ASSETS_DIR, { recursive: true });
const ctx: Ctx = { db, config, fetch: globalThis.fetch, exec: realExec, log: jsonLog };

if (config.APP_PASSWORD === "change-me") jsonLog("WARNING: APP_PASSWORD is the default. Set it in .env");
if (!config.OPENROUTER_API_KEY) jsonLog("WARNING: OPENROUTER_API_KEY not set: items will be fetched but not extracted");

if (config.SESSION_SECRET === "dev-secret-change-me") jsonLog("WARNING: SESSION_SECRET is the default. Set it in .env");
if (config.OPENROUTER_API_KEY) {
  // warn early if the configured model id does not exist on OpenRouter
  fetch(`${config.OPENROUTER_BASE_URL}/models`).then(r => r.json()).then(async (j: any) => {
    const s = await db.one<{ value: string }>("SELECT value FROM settings WHERE key='extraction_model'");
    const model = s?.value ?? config.EXTRACTION_MODEL;
    if (!j.data?.some((m: any) => m.id === model)) jsonLog(`WARNING: extraction model "${model}" not found on OpenRouter. Change it in Settings or EXTRACTION_MODEL.`);
  }).catch(() => jsonLog("could not check OpenRouter models"));
}

const stop = config.RUN_WORKER === "true" ? startWorker(ctx, config.WORKER_CONCURRENCY) : () => {};
const server = serve({ fetch: buildApp(ctx).fetch, port: config.PORT }, i => jsonLog(`listening on http://localhost:${i.port}`));

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stop(); server.close(); void db.close().then(() => process.exit(0)); });
