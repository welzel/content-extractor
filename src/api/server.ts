import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Ctx } from "../ctx.js";
import { api } from "./routes.js";

export function buildApp(ctx: Ctx, webDir = join(process.cwd(), "dist/web")) {
  const app = new Hono();
  app.get("/health", async c => { await ctx.db.query("SELECT 1"); return c.json({ ok: true }); });
  app.route("/api", api(ctx));
  app.use("/assets/*", serveStatic({ root: ctx.config.ASSETS_DIR, rewriteRequestPath: p => p.replace(/^\/assets/, "") }));
  app.use("/*", serveStatic({ root: webDir }));
  // SPA fallback
  const index = join(webDir, "index.html");
  app.get("*", c => (existsSync(index) ? c.html(readFileSync(index, "utf8")) : c.text("Web UI not built. Run: npm run web:build", 404)));
  return app;
}
