import { describe, it, expect, beforeEach } from "vitest";
import { testDb } from "./helpers.js";
import { enqueue, claim, complete, fail } from "../src/queue/queue.js";
import type { Db } from "../src/db/index.js";

let db: Db;
beforeEach(async () => { db = await testDb(); });

describe("queue", () => {
  it("claims, completes, dedupes", async () => {
    const a = await enqueue(db, "fetch_item", { itemId: 1 }, { dedupeKey: "f:1" });
    const b = await enqueue(db, "fetch_item", { itemId: 1 }, { dedupeKey: "f:1" });
    expect(a).toBeDefined(); expect(b).toBeUndefined();
    const j = await claim(db);
    expect(j?.payload.itemId).toBe(1);
    expect(await claim(db)).toBeUndefined();
    await complete(db, j!.id);
    expect(await enqueue(db, "fetch_item", { itemId: 1 }, { dedupeKey: "f:1" })).toBeDefined();
  });

  it("retries with backoff, then dead", async () => {
    await enqueue(db, "fetch_item", {}, { maxAttempts: 2 });
    let j = (await claim(db))!;
    expect(await fail(db, j, new Error("x"))).toBe(false);
    await db.query("UPDATE jobs SET run_at = now()");
    j = (await claim(db))!;
    expect(j.attempts).toBe(2);
    expect(await fail(db, j, new Error("y"))).toBe(true);
    expect((await db.one("SELECT status FROM jobs")).status).toBe("dead");
  });
});
