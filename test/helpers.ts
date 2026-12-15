import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { migrate, type Db } from "../src/db/index.js";

export async function testDb(): Promise<Db> {
  const pg = await PGlite.create({ extensions: { vector } });
  const db: Db = {
    async query(sql, params) { return (await pg.query(sql, params as any[])).rows as any[]; },
    async one(sql, params) { return (await pg.query(sql, params as any[])).rows[0] as any; },
    async tx(fn) { return fn(db); },   // PGlite: single connection, keep it simple
    async close() { await pg.close(); },
  };
  await migrate(db, () => {});
  return db;
}

export const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");

/** fetch mock: map of URL substring -> response body or function. */
export function mockFetch(routes: Record<string, string | ((url: string) => Response | string)>): typeof fetch {
  return (async (input: any) => {
    const url = typeof input === "string" ? input : input.url;
    const key = Object.keys(routes).find(k => url.includes(k));
    if (!key) return new Response("not found: " + url, { status: 404 });
    const r = routes[key];
    const v = typeof r === "function" ? r(url) : r;
    return typeof v === "string" ? new Response(v, { status: 200, headers: { "content-type": guess(url, v) } }) : v;
  }) as typeof fetch;
}
const guess = (url: string, body: string) =>
  body.trimStart().startsWith("<?xml") || url.includes("feed") ? "application/xml"
  : body.trimStart().startsWith("{") ? "application/json" : "text/html";
