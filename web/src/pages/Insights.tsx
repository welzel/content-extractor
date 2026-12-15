import { useState } from "react";
import { api, date, useApi } from "../api";

const KIND_LABEL: Record<string, string> = { core: "Core", insight: "Insight", hypothesis: "Hypothesis", process: "Process", claim: "Claim" };

export function InsightCard({ x, tsLink, withSource, collections, onChange }: { x: any; tsLink?: React.ReactNode; withSource?: boolean; collections?: any[]; onChange?: () => void }) {
  const [col, setCol] = useState("");
  return (
    <div className="card insight" style={{ marginBottom: 8 }}>
      <div className="row between">
        <span className="pill">{KIND_LABEL[x.kind]}{x.actionability ? ` · ${x.actionability}/5` : ""}{x.detail?.type ? ` · ${x.detail.type}` : ""}</span>
        {x.used_at && <span className="pill ok">used</span>}
      </div>
      <div className={x.kind === "core" ? "core" : ""} style={{ marginTop: 6 }}>{x.text}</div>
      {x.action && <div className="action">→ {x.action}</div>}
      {x.kind === "core" && x.detail?.summary && <div className="small muted">{x.detail.summary}</div>}
      {x.detail?.how_to_test && <div className="small">Test: {x.detail.how_to_test}</div>}
      {x.detail?.steps && <ol className="small">{x.detail.steps.map((s: string, i: number) => <li key={i}>{s}</li>)}</ol>}
      {x.detail?.when_to_use && <div className="small muted">When: {x.detail.when_to_use}</div>}
      {x.evidence_quote && <div className="quote">"{x.evidence_quote}" {tsLink}</div>}
      {withSource && (
        <div className="row small" style={{ marginTop: 6 }}>
          <a href={`#/library/${x.item_id}`}>{x.item_title}</a><span className="muted">{x.author} · {date(x.published_at)}</span>
          <span style={{ flex: 1 }} />
          {collections && <select value={col} onChange={async e => { setCol(e.target.value); if (e.target.value) { await api(`/collections/${e.target.value}/insights`, { body: { insightId: x.id } }); setCol(""); onChange?.(); } }}>
            <option value="">Add to collection…</option>{collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
          <button onClick={() => api(`/insights/${x.id}/used`, { body: {} }).then(onChange)}>{x.used_at ? "Unmark used" : "Mark used"}</button>
        </div>)}
    </div>
  );
}

export function Insights({ query }: { query: URLSearchParams }) {
  const [f, setF] = useState({ kind: "core", q: "", topic: query.get("topic") ?? "", min_actionability: "", used: "" });
  const [offset, setOffset] = useState(0);
  const qs = new URLSearchParams(Object.entries({ ...f, limit: "30", offset: String(offset) }).filter(([, v]) => v) as [string, string][]);
  const { data, reload } = useApi<any>(`/insights?${qs}`);
  const cols = useApi<any>("/collections");
  const topics = useApi<any>("/topics?limit=40");
  return (
    <>
      <h1>Insights</h1>
      <div className="row" style={{ marginBottom: 12 }}>
        <input style={{ flex: 1, minWidth: 220 }} placeholder="Search insights" value={f.q} onChange={e => { setF({ ...f, q: e.target.value }); setOffset(0); }} />
        <select value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}><option value="">All kinds</option>{Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select value={f.topic} onChange={e => setF({ ...f, topic: e.target.value })}><option value="">All topics</option>{topics.data?.topics.map((t: any) => <option key={t.label}>{t.label}</option>)}</select>
        <select value={f.min_actionability} onChange={e => setF({ ...f, min_actionability: e.target.value })}><option value="">Any actionability</option>{[3, 4, 5].map(n => <option key={n} value={n}>≥ {n}</option>)}</select>
        <select value={f.used} onChange={e => setF({ ...f, used: e.target.value })}><option value="">Used or not</option><option value="0">Not used</option><option value="1">Used</option></select>
      </div>
      <p className="small muted">{data?.total ?? 0} results. Clusters of similar insights come in stage 3.</p>
      {data?.insights.map((x: any) => <InsightCard key={x.id} x={x} withSource collections={cols.data?.collections} onChange={reload} />)}
      <div className="row"><button disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 30))}>Previous</button><button disabled={(data?.total ?? 0) <= offset + 30} onClick={() => setOffset(offset + 30)}>Next</button></div>
    </>
  );
}

export function Collections({ id }: { id?: number }) {
  const cols = useApi<any>("/collections");
  const [name, setName] = useState("");
  const items = useApi<any>(id ? `/insights?collection=${id}&limit=200` : null);
  const current = cols.data?.collections.find((c: any) => c.id === id);
  return (
    <>
      <h1>{current ? current.name : "Collections"}</h1>
      {!id && <>
        <div className="row" style={{ marginBottom: 12 }}>
          <input placeholder="New collection" value={name} onChange={e => setName(e.target.value)} />
          <button className="primary" disabled={!name} onClick={async () => { await api("/collections", { body: { name } }); setName(""); void cols.reload(); }}>Create</button>
        </div>
        <table><tbody>{cols.data?.collections.map((c: any) => <tr key={c.id}><td><a href={`#/collections/${c.id}`}>{c.name}</a></td><td>{c.n} insights</td></tr>)}</tbody></table>
        {cols.data?.collections.length === 0 && <p className="muted">No collections yet. Add insights to a collection from the Insights page.</p>}
      </>}
      {id && <>
        <p><a href="#/collections">← all collections</a></p>
        {items.data?.insights.map((x: any) => (
          <div key={x.id}>
            <InsightCard x={x} withSource onChange={items.reload} />
            <button className="small" onClick={() => api(`/collections/${id}/insights/${x.id}`, { method: "DELETE" }).then(items.reload)}>Remove from collection</button>
          </div>))}
      </>}
    </>
  );
}
