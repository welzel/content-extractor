import { useCallback, useEffect, useState } from "react";

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers: opts.body ? { "content-type": "application/json" } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.startsWith("/login")) { window.location.hash = "#/login"; }
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data as T;
}

/** Load data; reload() to refresh; optional polling interval (ms). */
export function useApi<T = any>(path: string | null, pollMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    if (!path) return;
    try { setData(await api<T>(path)); setError(null); } catch (e) { setError(String((e as Error).message)); }
  }, [path]);
  useEffect(() => { void reload(); if (!pollMs) return; const t = setInterval(reload, pollMs); return () => clearInterval(t); }, [reload, pollMs]);
  return { data, error, reload };
}

export const date = (s?: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");
export const ago = (s?: string | null) => {
  if (!s) return "never";
  const d = (Date.now() - +new Date(s)) / 1000;
  const f = Math.abs(d);
  const v = f < 90 ? `${Math.round(f)} s` : f < 5400 ? `${Math.round(f / 60)} min` : f < 129600 ? `${Math.round(f / 3600)} h` : `${Math.round(f / 86400)} d`;
  return d >= 0 ? `${v} ago` : `in ${v}`;
};
export const ts = (s: number) => { const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60; return (h ? `${h}:${String(m).padStart(2, "0")}` : m) + ":" + String(r).padStart(2, "0"); };

const STATE_CLASS: Record<string, string> = { extracted: "ok", active: "ok", failed: "bad", error: "bad", no_content: "warn", skipped: "", duplicate: "", paused: "warn", awaiting_backfill: "accent" };
export const stateClass = (s: string) => STATE_CLASS[s] ?? "";
