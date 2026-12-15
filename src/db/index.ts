import pg from "pg";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Minimal DB interface: implemented by node-postgres (prod) and PGlite (tests). */
export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = any>(sql: string, params?: unknown[]): Promise<T | undefined>;
  tx<R>(fn: (db: Db) => Promise<R>): Promise<R>;
  close(): Promise<void>;
}

export function pgDb(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const wrap = (c: pg.Pool | pg.PoolClient): Db => ({
    async query(sql, params) { return (await c.query(sql, params as any[])).rows; },
    async one(sql, params) { return (await c.query(sql, params as any[])).rows[0]; },
    async tx(fn) {
      if (!("release" in c)) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const r = await fn(wrap(client));
          await client.query("COMMIT");
          return r;
        } catch (e) { await client.query("ROLLBACK"); throw e; }
        finally { client.release(); }
      }
      return fn(wrap(c)); // nested: reuse transaction
    },
    async close() { if (!("release" in c)) await pool.end(); },
  });
  return wrap(pool);
}

const MIG_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");

export async function migrate(db: Db, log = console.log) {
  await db.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  const done = new Set((await db.query<{ name: string }>("SELECT name FROM schema_migrations")).map(r => r.name));
  for (const f of readdirSync(MIG_DIR).filter(f => f.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    const sql = readFileSync(join(MIG_DIR, f), "utf8");
    await db.tx(async t => {
      await execMulti(t, sql);
      await t.query("INSERT INTO schema_migrations(name) VALUES ($1)", [f]);
    });
    log(`migrated ${f}`);
  }
}

/** Run a multi-statement SQL file (split on ; at line end, ignoring comments). */
async function execMulti(db: Db, sql: string) {
  const stmts = sql.replace(/--.*$/gm, "").split(/;\s*$/m).map(s => s.trim()).filter(Boolean);
  for (const s of stmts) await db.query(s);
}
