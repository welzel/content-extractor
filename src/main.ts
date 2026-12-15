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

const stop = config.RUN_WORKER === "true" ? startWorker(ctx, config.WORKER_CONCURRENCY) : () => {};
const server = serve({ fetch: buildApp(ctx).fetch, port: config.PORT }, i => jsonLog(`listening on http://localhost:${i.port}`));

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stop(); server.close(); void db.close().then(() => process.exit(0)); });
