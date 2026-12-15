import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Db } from "./db/index.js";
import type { Config } from "./config.js";

export type Exec = (cmd: string, args: string[], opts?: { timeoutMs?: number; cwd?: string }) => Promise<{ stdout: string; stderr: string }>;

/** Everything a job or route needs; replaced with fakes in tests. */
export interface Ctx {
  db: Db;
  config: Config;
  fetch: typeof fetch;
  exec: Exec;
  log: (msg: string, extra?: Record<string, unknown>) => void;
}

const pexec = promisify(execFile);
export const realExec: Exec = async (cmd, args, opts = {}) => {
  const r = await pexec(cmd, args, { timeout: opts.timeoutMs ?? 120_000, cwd: opts.cwd, maxBuffer: 64 * 1024 * 1024 });
  return { stdout: r.stdout.toString(), stderr: r.stderr.toString() };
};

export const jsonLog = (msg: string, extra?: Record<string, unknown>) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

export class HttpError extends Error {
  constructor(public status: number, public url: string) { super(`HTTP ${status} for ${url}`); }
}

/** GET text with UA, timeout and status check. */
export async function getText(ctx: Ctx, url: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<{ text: string; finalUrl: string; headers: Headers }> {
  const res = await ctx.fetch(url, {
    ...init,
    headers: { "user-agent": ctx.config.USER_AGENT, "accept-language": "en", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "follow",
  });
  if (!res.ok) throw new HttpError(res.status, url);
  return { text: await res.text(), finalUrl: res.url || url, headers: res.headers };
}

export async function getJson<T = any>(ctx: Ctx, url: string, init: RequestInit = {}): Promise<T> {
  return JSON.parse((await getText(ctx, url, init)).text);
}
