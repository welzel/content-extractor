import { useState } from "react";
import { ago, api, date, stateClass, useApi } from "../api";

export function Sources() {
  const [filter, setFilter] = useState({ platform: "", status: "", errors: false });
  const qs = new URLSearchParams({ ...(filter.platform && { platform: filter.platform }), ...(filter.status && { status: filter.status }), ...(filter.errors && { errors: "1" }) });
  const { data, reload } = useApi<any>(`/sources?${qs}`, 15_000);
  const [input, setInput] = useState(""); const [msg, setMsg] = useState("");
  const add = async () => {
    setMsg("Resolving…");
    try {
      const r = await api("/sources", { body: { input } });
      if (r.sourceId) { window.location.hash = `#/sources/${r.sourceId}`; return; }
      setMsg(r.existed ? "Already in the library." : "Added as a single item."); setInput(""); void reload();
    } catch (e) { setMsg(String((e as Error).message)); }
  };
  return (
    <>
      <h1>Sources</h1>
      <div className="row" style={{ marginBottom: 14 }}>
        <input style={{ flex: 1, minWidth: 300 }} placeholder="Channel, playlist, blog, Substack or Medium URL" value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => e.key === "Enter" && add()} />
        <button className="primary" onClick={add} disabled={!input}>Add source</button>
        <span className="small muted">{msg}</span>
      </div>
      <div className="row" style={{ marginBottom: 10 }}>
        <select value={filter.platform} onChange={e => setFilter({ ...filter, platform: e.target.value })}>
          <option value="">All platforms</option>{["youtube", "substack", "medium", "blog"].map(p => <option key={p}>{p}</option>)}</select>
        <select value={filter.status} onChange={e => setFilter({ ...filter, status: e.target.value })}>
          <option value="">All states</option>{["active", "awaiting_backfill", "analyzing", "paused", "error"].map(p => <option key={p}>{p}</option>)}</select>
        <label className="small"><input type="checkbox" checked={filter.errors} onChange={e => setFilter({ ...filter, errors: e.target.checked })} /> has errors</label>
      </div>
      <table>
        <thead><tr><th>Source</th><th>State</th><th>Last / next check</th><th>Items</th><th>New 7 d</th><th>Failed</th><th>Pending</th><th>Per week</th><th>Top topics (90 d)</th></tr></thead>
        <tbody>{data?.sources.map((s: any) => (
          <tr key={s.id}>
            <td><a href={`#/sources/${s.id}`}>{s.title ?? s.input}</a><div className="small muted">{s.platform}</div></td>
            <td><span className={`pill ${stateClass(s.status)}`}>{s.status}</span>{s.last_error && <div className="small error" title={s.last_error}>error</div>}</td>
            <td className="small">{ago(s.last_polled_at)}<br /><span className="muted">{s.sync_enabled && s.status === "active" ? ago(s.next_poll_at) : "-"}</span></td>
            <td>{s.items_total}</td><td>{s.new_7d}</td><td className={s.failed ? "error" : ""}>{s.failed}</td><td>{s.pending}</td><td>{s.per_week}</td>
            <td className="small">{s.top_topics.join(", ")}</td>
          </tr>))}
        </tbody>
      </table>
      {data?.sources.length === 0 && <p className="muted">No sources yet.</p>}
    </>
  );
}

function BackfillChoice({ id, analysis, onDone }: { id: number; analysis: any; onDone: () => void }) {
  const [mode, setMode] = useState("last"); const [n, setN] = useState(20); const [since, setSince] = useState("");
  const a = analysis?.result;
  const count = !a ? 0 : mode === "none" ? 0 : mode === "last" ? Math.min(n, a.itemsAvailable ?? a.itemsInFeed) : a.itemsAvailable ?? a.itemsInFeed;
  const go = async () => {
    const body = mode === "last" ? { mode, n } : mode === "since" ? { mode, since } : { mode };
    await api(`/sources/${id}/backfill`, { body }); onDone();
  };
  return (
    <div className="card">
      <h3>Backfill</h3>
      <div className="row">
        <select value={mode} onChange={e => setMode(e.target.value)}>
          <option value="none">No backfill (new items only)</option><option value="last">Last N items</option>
          <option value="since">Since date</option><option value="all">All available</option></select>
        {mode === "last" && <input type="number" min={1} value={n} onChange={e => setN(Number(e.target.value))} style={{ width: 90 }} />}
        {mode === "since" && <input type="date" value={since} onChange={e => setSince(e.target.value)} />}
        <button className="primary" onClick={go} disabled={mode === "since" && !since}>Start</button>
      </div>
      {a && mode !== "none" && mode !== "since" && <p className="small muted">≈ {count} items, ≈ ${(count * (a.estimate.costUsd / Math.max(1, a.estimate.items))).toFixed(2)} extraction cost.</p>}
    </div>
  );
}

export function SourceDetail({ id }: { id: number }) {
  const { data, reload } = useApi<any>(`/sources/${id}`, 10_000);
  const items = useApi<any>(`/items?source=${id}&limit=100`, 15_000);
  if (!data) return null;
  const s = data.source; const a = data.analysis?.result;
  const act = async (path: string, body: object = {}) => { await api(`/sources/${id}${path}`, { body }); void reload(); void items.reload(); };
  const patch = async (b: object) => { await api(`/sources/${id}`, { method: "PATCH", body: b }); void reload(); };
  // 52 weekly slots, oldest first (weeks start Monday, matching Postgres date_trunc('week'))
  const byWeek = new Map(data.weekly.map((w: any) => [String(w.week).slice(0, 10), w.n]));
  const monday = new Date(); monday.setUTCHours(0, 0, 0, 0); monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const weeks = Array.from({ length: 52 }, (_, i) => { const d = new Date(+monday - (51 - i) * 7 * 864e5).toISOString().slice(0, 10); return { week: d, n: Number(byWeek.get(d) ?? 0) }; });
  const max = Math.max(1, ...weeks.map(w => w.n));
  return (
    <>
      <div className="row between"><h1>{s.title ?? s.input}</h1><span className={`pill ${stateClass(s.status)}`}>{s.status}</span></div>
      <p className="small muted"><a href={s.url} target="_blank">{s.url}</a> · {s.platform} · checked {ago(s.last_polled_at)}{s.last_error && <span className="error"> · {s.last_error.slice(0, 200)}</span>}</p>

      {s.status === "analyzing" && <div className="card">Analyzing source…</div>}
      {a && (
        <div className="card" style={{ marginBottom: 12 }}>
          <h3>Analysis</h3>
          <div className="grid small">
            <div><b>{a.itemsAvailable ?? "?"}</b> items available ({a.itemsInFeed} in feed)</div>
            <div>{a.dateRange.from ? `${date(a.dateRange.from)} to ${date(a.dateRange.to)}` : "dates unknown"}</div>
            <div>{a.postsPerWeek ?? "?"} posts / week</div>
            <div>Full text in feed: {a.fullTextInFeed == null ? "n/a" : a.fullTextInFeed ? "yes" : "no, extracted from page"}</div>
            <div>Backfill: <b>{a.backfill.possible}</b> via {a.backfill.method}{a.backfill.note ? ` (${a.backfill.note})` : ""}</div>
            <div>All items: ≈ ${a.estimate.costUsd.toFixed(2)}, ≈ {a.estimate.minutes} min</div>
          </div>
          <div className="small" style={{ marginTop: 8 }}>Latest: {a.latest.map((l: any, i: number) => <span key={i}>{i ? " · " : ""}<a href={l.url} target="_blank">{l.title}</a></span>)}</div>
        </div>)}
      {(s.status === "awaiting_backfill" || s.status === "active") && <BackfillChoice id={id} analysis={data.analysis} onDone={reload} />}

      <h2>Settings</h2>
      <div className="row">
        <button onClick={() => patch({ paused: s.status !== "paused" })}>{s.status === "paused" ? "Resume" : "Pause"}</button>
        <button onClick={() => act("/poll")}>Check now</button>
        <button onClick={() => act("/retry-failed")}>Retry failed</button>
        <button onClick={() => confirm("Re-run extraction for all items of this source? This costs LLM credits.") && act("/reextract")}>Re-extract all</button>
        <button onClick={() => act("/reanalyze")}>Re-analyze</button>
        {s.platform === "youtube" && <>
          <label className="small"><input type="checkbox" checked={!!s.filters.excludeShorts} onChange={e => patch({ filters: { ...s.filters, excludeShorts: e.target.checked } })} /> exclude Shorts</label>
          <label className="small"><input type="checkbox" checked={!!s.filters.excludeLive} onChange={e => patch({ filters: { ...s.filters, excludeLive: e.target.checked } })} /> exclude live streams</label></>}
        <button onClick={async () => { if (confirm("Remove this source? Items stay in the library.")) { await api(`/sources/${id}`, { method: "DELETE" }); window.location.hash = "#/sources"; } }}>Remove</button>
      </div>

      <div className="row" style={{ alignItems: "stretch", marginTop: 16 }}>
        <div className="card" style={{ flex: 2, minWidth: 300 }}>
          <h3>Posting frequency (weekly, 12 months)</h3>
          <div className="bars">{weeks.map(w => <div key={w.week} title={`week of ${w.week}: ${w.n}`} style={{ height: `${Math.max(w.n ? 6 : 1, 100 * w.n / max)}%`, opacity: w.n ? 1 : 0.25 }} />)}</div>
          <div className="small muted" style={{ marginTop: 6 }}>{data.counts.map((c: any) => `${c.state}: ${c.n}`).join(" · ")}</div>
        </div>
        <div className="card" style={{ flex: 1, minWidth: 260 }}>
          <h3>Topics, 90 days</h3>
          {data.topics90.map((t: any) => <div key={t.label} className="share"><span>{t.label}</span><div className="bar"><div style={{ width: `${t.share * 100}%` }} /></div><span className="small">{Math.round(t.share * 100)}%</span></div>)}
          {!data.topics90.length && <span className="small muted">none yet</span>}
        </div>
      </div>

      <h2>Items</h2>
      <table><thead><tr><th>Title</th><th>Published</th><th>State</th><th>Core insight</th></tr></thead><tbody>
        {items.data?.items.map((i: any) => (
          <tr key={i.id}><td><a href={`#/library/${i.id}`}>{i.title ?? i.canonical_url}</a></td><td className="small">{date(i.published_at)}</td>
            <td><span className={`pill ${stateClass(i.state)}`}>{i.state}</span></td><td className="small">{i.core_insight}</td></tr>))}
      </tbody></table>

      {data.errors.length > 0 && <><h2>Errors (last 20)</h2>
        <table><tbody>{data.errors.map((e: any, k: number) => <tr key={k}><td><a href={`#/library/${e.item_id}`}>{e.title ?? e.item_id}</a></td><td>{e.state}</td><td className="small">{e.error_code}: {e.detail}</td><td className="small muted">{ago(e.at)}</td></tr>)}</tbody></table></>}
    </>
  );
}
