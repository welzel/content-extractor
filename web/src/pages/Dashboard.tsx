import { ago, useApi } from "../api";

const PIPE = ["queued", "fetching", "fetched", "extracting", "extracted", "no_content", "skipped", "duplicate", "failed"];

export function Dashboard() {
  const { data: d } = useApi<any>("/dashboard", 10_000);
  if (!d) return null;
  const st = Object.fromEntries(d.states.map((s: any) => [s.state, s.n]));
  const src = Object.fromEntries(d.sources.map((s: any) => [s.status, s.n]));
  const errRate = d.errors24.total ? Math.round(100 * d.errors24.failed / d.errors24.total) : 0;
  const pct = d.cost.budgetEur ? Math.round(100 * d.cost.spentEur / d.cost.budgetEur) : 0;
  return (
    <>
      <h1>Dashboard</h1>
      {!d.llmConfigured && <div className="banner">OPENROUTER_API_KEY is not set: content is fetched, but no insights are extracted.</div>}
      {pct >= 100 && <div className="banner">Monthly budget reached. Extraction is paused until next month or until an admin raises the budget.</div>}
      <div className="grid">
        <a className="card tile" href="#/insights"><div className="n">{d.insights7}</div><div className="l">new insights, 7 days</div></a>
        <a className="card tile" href="#/library?state=queued"><div className="n">{(st.queued ?? 0) + (st.fetching ?? 0) + (st.fetched ?? 0) + (st.extracting ?? 0)}</div><div className="l">items in pipeline</div></a>
        <a className="card tile" href="#/library?state=failed"><div className="n">{st.failed ?? 0}</div><div className="l">failed items</div></a>
        <div className="card tile"><div className="n">{errRate}%</div><div className="l">fetch error rate, 24 h ({d.errors24.total} attempts)</div></div>
        <a className="card tile" href="#/sources"><div className="n">{src.active ?? 0}</div><div className="l">active sources{src.error ? `, ${src.error} with errors` : ""}{src.awaiting_backfill ? `, ${src.awaiting_backfill} awaiting backfill` : ""}</div></a>
        <a className="card tile" href="#/settings"><div className="n">{d.cost.spentEur.toFixed(2)} €</div><div className="l">of {d.cost.budgetEur} € this month ({pct}%)</div></a>
      </div>

      <h2>Pipeline</h2>
      <div className="row">{PIPE.map(s => <a key={s} href={`#/library?state=${s}`} className="pill">{s}: {st[s] ?? 0}</a>)}</div>

      <h2>Recent problems</h2>
      {d.recentErrors.length === 0 ? <p className="muted">None.</p> : (
        <table><thead><tr><th>Item</th><th>State</th><th>Reason</th><th>When</th></tr></thead><tbody>
          {d.recentErrors.map((e: any, i: number) => (
            <tr key={i}><td><a href={`#/library/${e.item_id}`}>{e.title ?? `Item ${e.item_id}`}</a></td><td>{e.state}</td>
              <td className="small">{e.error_code}{e.detail ? `: ${e.detail.slice(0, 140)}` : ""}</td><td className="small muted">{ago(e.at)}</td></tr>))}
        </tbody></table>)}
    </>
  );
}
