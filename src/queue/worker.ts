import type { Ctx } from "../ctx.js";
import { claim, complete, enqueue, fail, PermanentError, reclaimStale, RetryLater, type Job } from "./queue.js";
import { handlers } from "../jobs/handlers.js";
import { setItemState } from "../services.js";

/** Run one claimed job. Exported for tests. */
export async function runJob(ctx: Ctx, job: Job) {
  try {
    await handlers[job.kind](ctx, job.payload, job);
    await complete(ctx.db, job.id);
  } catch (e) {
    const dead = await fail(ctx.db, job, e, e instanceof PermanentError ? null : e instanceof RetryLater ? e.seconds : undefined);
    const itemId = job.payload?.itemId;
    if (itemId && e instanceof RetryLater) {
      await ctx.db.query("UPDATE items SET last_error=$2, updated_at=now() WHERE id=$1", [itemId, `${e.code}: ${e.message}`.slice(0, 1000)]);
    }
    if (dead && itemId && !(e instanceof PermanentError)) {
      await setItemState(ctx, itemId, "failed", (e as any)?.code ?? "error", String(e));
    }
    if (!(e instanceof RetryLater)) ctx.log("job failed", { id: job.id, kind: job.kind, dead, error: String(e).slice(0, 300) });
  }
}

/** Process jobs until the queue has nothing due. For tests and one-off runs. */
export async function drain(ctx: Ctx, maxJobs = 1000) {
  let n = 0;
  for (let j = await claim(ctx.db); j && n < maxJobs; j = await claim(ctx.db)) { await runJob(ctx, j); n++; }
  return n;
}

/** Enqueue polls for sources that are due. */
export async function schedulePolls(ctx: Ctx) {
  const due = await ctx.db.query<{ id: number }>(
    `SELECT id FROM sources WHERE deleted_at IS NULL AND sync_enabled AND status IN ('active','error')
       AND (next_poll_at IS NULL OR next_poll_at <= now())`);
  for (const s of due) await enqueue(ctx.db, "poll_source", { sourceId: s.id }, { dedupeKey: `poll:${s.id}`, maxAttempts: 1 });
}

/** Long-running worker: N concurrent loops + scheduler. Returns a stop function. */
export function startWorker(ctx: Ctx, concurrency: number) {
  let running = true;
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const loop = async () => {
    while (running) {
      try {
        const j = await claim(ctx.db);
        if (j) await runJob(ctx, j); else await sleep(1000);
      } catch (e) { ctx.log("worker loop error", { error: String(e) }); await sleep(5000); }
    }
  };
  const scheduler = async () => {
    let tick = 0;
    while (running) {
      try {
        await schedulePolls(ctx);
        if (tick++ % 10 === 0) await reclaimStale(ctx.db);
      } catch (e) { ctx.log("scheduler error", { error: String(e) }); }
      await sleep(30_000);
    }
  };
  for (let i = 0; i < concurrency; i++) void loop();
  void scheduler();
  return () => { running = false; };
}
