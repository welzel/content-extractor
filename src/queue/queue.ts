import type { Db } from "../db/index.js";

export type JobKind =
  | "resolve_source" | "poll_source" | "backfill_source"
  | "fetch_item" | "extract_item" | "compute_stats";

export interface Job { id: number; kind: JobKind; payload: any; attempts: number; max_attempts: number; }

export interface EnqueueOpts { runAt?: Date; dedupeKey?: string; maxAttempts?: number; }

/** Enqueue a job. With dedupeKey, a queued/running job with the same key is not duplicated. */
export async function enqueue(db: Db, kind: JobKind, payload: unknown, o: EnqueueOpts = {}) {
  const row = await db.one<{ id: number }>(
    `INSERT INTO jobs(kind, payload, run_at, dedupe_key, max_attempts)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued','running') DO NOTHING
     RETURNING id`,
    [kind, JSON.stringify(payload), o.runAt ?? new Date(), o.dedupeKey ?? null, o.maxAttempts ?? 5]);
  return row?.id;
}

export async function claim(db: Db, kinds?: JobKind[]): Promise<Job | undefined> {
  return db.one<Job>(
    `UPDATE jobs SET status='running', locked_at=now(), attempts=attempts+1
     WHERE id = (
       SELECT id FROM jobs WHERE status='queued' AND run_at <= now()
       ${kinds ? "AND kind = ANY($1)" : ""}
       ORDER BY run_at, id FOR UPDATE SKIP LOCKED LIMIT 1)
     RETURNING id, kind, payload, attempts, max_attempts`, kinds ? [kinds] : []);
}

export async function complete(db: Db, id: number) {
  await db.query("UPDATE jobs SET status='done', finished_at=now(), locked_at=NULL WHERE id=$1", [id]);
}

/** Retry with exponential backoff (30 s, 2 min, 8 min, ...) or mark dead. `retryIn` overrides. */
export async function fail(db: Db, job: Job, err: unknown, retryIn?: number | null) {
  const msg = err instanceof Error ? err.message : String(err);
  const dead = retryIn === null || job.attempts >= job.max_attempts;
  const delay = retryIn ?? 30 * 4 ** (job.attempts - 1);
  await db.query(
    `UPDATE jobs SET status=$2, last_error=$3, locked_at=NULL,
       run_at = now() + ($4 || ' seconds')::interval, finished_at = CASE WHEN $2='dead' THEN now() END
     WHERE id=$1`, [job.id, dead ? "dead" : "queued", msg.slice(0, 2000), String(delay)]);
  return dead;
}

/** Re-queue jobs stuck in running (worker crash). */
export async function reclaimStale(db: Db, minutes = 15) {
  await db.query(`UPDATE jobs SET status='queued', locked_at=NULL
                  WHERE status='running' AND locked_at < now() - ($1 || ' minutes')::interval`, [String(minutes)]);
}

/** Thrown by handlers to stop retries (e.g. no captions, budget reached handled separately). */
export class PermanentError extends Error { constructor(msg: string, public code = "permanent") { super(msg); } }
/** Thrown to retry at a specific delay (seconds). */
export class RetryLater extends Error { constructor(msg: string, public seconds: number, public code = "retry") { super(msg); } }
