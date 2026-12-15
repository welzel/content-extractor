import { useMemo, useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { ago, api, date, stateClass, ts, useApi } from "../api";
import { InsightCard } from "./Insights";

export function Library({ query }: { query: URLSearchParams }) {
  const [q, setQ] = useState(query.get("q") ?? "");
  const [f, setF] = useState({ state: query.get("state") ?? "", type: "", platform: "", topic: query.get("topic") ?? "", tag: query.get("tag") ?? "" });
  const [offset, setOffset] = useState(0);
  const qs = new URLSearchParams(Object.entries({ ...f, q, limit: "50", offset: String(offset) }).filter(([, v]) => v) as [string, string][]);
  const { data } = useApi<any>(`/items?${qs}`, 20_000);
  const tags = useApi<any>("/tags");
  return (
    <>
      <h1>Library</h1>
      <div className="row" style={{ marginBottom: 12 }}>
        <input style={{ flex: 1, minWidth: 240 }} placeholder="Search full text" value={q} onChange={e => { setQ(e.target.value); setOffset(0); }} />
        <select value={f.type} onChange={e => setF({ ...f, type: e.target.value })}><option value="">All types</option><option value="video">video</option><option value="article">article</option></select>
        <select value={f.platform} onChange={e => setF({ ...f, platform: e.target.value })}><option value="">All platforms</option>{["youtube", "substack", "medium", "blog"].map(p => <option key={p}>{p}</option>)}</select>
        <select value={f.state} onChange={e => setF({ ...f, state: e.target.value })}><option value="">All states</option>{["queued", "fetching", "fetched", "extracting", "extracted", "no_content", "skipped", "duplicate", "failed"].map(p => <option key={p}>{p}</option>)}</select>
        <select value={f.tag} onChange={e => setF({ ...f, tag: e.target.value })}><option value="">All tags</option>{tags.data?.tags.map((t: any) => <option key={t.name}>{t.name}</option>)}</select>
        {f.topic && <span className="pill accent" onClick={() => setF({ ...f, topic: "" })} style={{ cursor: "pointer" }}>topic: {f.topic} ×</span>}
      </div>
      <p className="small muted">{data?.total ?? 0} items</p>
      <table><thead><tr><th>Title</th><th>Published</th><th>State</th><th>Core insight</th></tr></thead><tbody>
        {data?.items.map((i: any) => (
          <tr key={i.id}>
            <td><a href={`#/library/${i.id}`}>{i.title ?? i.canonical_url}</a><div className="small muted">{i.platform} · {i.author}</div></td>
            <td className="small">{date(i.published_at)}</td>
            <td><span className={`pill ${stateClass(i.state)}`}>{i.state}</span>{i.paywalled && <span className="pill warn">paywalled</span>}</td>
            <td className="small">{i.core_insight}{i.topics.length > 0 && <div className="muted">{i.topics.slice(0, 4).join(", ")}</div>}</td>
          </tr>))}
      </tbody></table>
      <div className="row" style={{ marginTop: 10 }}>
        <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>Previous</button>
        <button disabled={(data?.total ?? 0) <= offset + 50} onClick={() => setOffset(offset + 50)}>Next</button>
      </div>
    </>
  );
}

function Markdown({ md, videoId }: { md: string; videoId?: string }) {
  const html = useMemo(() => {
    // turn [mm:ss] transcript markers into links into the video
    const withLinks = videoId ? md.replace(/^\[((\d+:)?\d+:\d{2})\]/gm, (_m, t: string) => {
      const sec = t.split(":").reduce((a, x) => a * 60 + Number(x), 0);
      return `[\\[${t}\\]](https://www.youtube.com/watch?v=${videoId}&t=${sec}s)`;
    }) : md;
    return DOMPurify.sanitize(marked.parse(withLinks, { async: false }) as string);
  }, [md, videoId]);
  return <div className="content card" style={{ whiteSpace: "normal" }} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function ItemDetail({ id }: { id: number }) {
  const { data, reload } = useApi<any>(`/items/${id}`, 10_000);
  const [tab, setTab] = useState("insights");
  const [tag, setTag] = useState("");
  if (!data) return null;
  const { item, content, extraction, insights } = data;
  const core = insights.find((x: any) => x.kind === "core");
  const rest = insights.filter((x: any) => x.kind !== "core");
  const r = extraction?.result;
  const videoId = item.type === "video" ? item.external_id : undefined;
  const link = (s: number | null) => s != null && videoId ? <a href={`https://www.youtube.com/watch?v=${videoId}&t=${s}s`} target="_blank">[{ts(s)}]</a> : null;
  return (
    <>
      <div className="row between"><h1>{item.title ?? item.canonical_url}</h1><span className={`pill ${stateClass(item.state)}`}>{item.state}</span></div>
      <p className="small muted">
        <a href={item.canonical_url} target="_blank">{item.canonical_url}</a> · {item.author} · {date(item.published_at)}
        {data.sources.map((s: any) => <span key={s.id}> · <a href={`#/sources/${s.id}`}>{s.title}</a></span>)}
        {item.paywalled && <span className="pill warn">paywalled: partial text</span>}
      </p>
      {item.last_error && <p className="small error">{item.last_error}</p>}

      {core && <div className="card insight" style={{ marginBottom: 12 }}>
        <div className="core">{core.text}</div>
        <div className="action">→ {core.action}</div>
        {core.detail?.summary && <p className="muted">{core.detail.summary}</p>}
      </div>}

      <div className="row" style={{ marginBottom: 12 }}>
        {data.topics.map((t: any) => <a key={t.label} className="pill" href={`#/library?topic=${encodeURIComponent(t.label)}`}>{t.label}</a>)}
        {data.tags.map((t: string) => <span key={t} className="pill accent">#{t} <a onClick={() => api(`/items/${id}/tags/${encodeURIComponent(t)}`, { method: "DELETE" }).then(reload)}>×</a></span>)}
        <input placeholder="add tag" value={tag} style={{ width: 110 }} onChange={e => setTag(e.target.value)}
          onKeyDown={async e => { if (e.key === "Enter" && tag) { await api(`/items/${id}/tags`, { body: { name: tag } }); setTag(""); void reload(); } }} />
        <span style={{ flex: 1 }} />
        <select onChange={e => { if (e.target.value) window.open(`/api/items/${id}/export?format=${e.target.value}`); e.target.value = ""; }}>
          <option value="">Export…</option><option value="md">Markdown</option><option value="txt">Text</option><option value="json">JSON</option>
          {content?.segments && <><option value="srt">SRT</option><option value="vtt">VTT</option></>}</select>
        <button onClick={() => api(`/items/${id}/reextract`, { body: {} }).then(reload)} disabled={!content}>Re-extract</button>
        {["failed", "no_content"].includes(item.state) && <button onClick={() => api(`/items/${id}/retry`, { body: {} }).then(reload)}>Retry fetch</button>}
      </div>

      <div className="tabs">{["insights", "content", "entities", "history"].map(t => <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{t}</button>)}</div>

      {tab === "insights" && (rest.length ? rest.map((x: any) => <InsightCard key={x.id} x={x} tsLink={link(x.timestamp_s)} />) : <p className="muted">No insights yet.</p>)}
      {tab === "insights" && r?.quotes?.length > 0 && <><h2>Quotes</h2>{r.quotes.map((q: any, i: number) => <div key={i} className="quote">"{q.text}" {q.speaker && `(${q.speaker})`} {link(q.timestamp_s)}</div>)}</>}
      {tab === "content" && (content ? <Markdown md={content.markdown} videoId={videoId} /> : <p className="muted">No content.</p>)}
      {tab === "entities" && (r ? <table><thead><tr><th>Name</th><th>Type</th><th>Role</th><th>Evidence</th></tr></thead><tbody>
        {r.entities.map((e: any, i: number) => <tr key={i}><td>{e.name}</td><td>{e.type}{e.subtype ? ` / ${e.subtype}` : ""}</td><td>{e.role}</td><td className="small muted">{e.evidence_quote}</td></tr>)}
        {r.relations.map((e: any, i: number) => <tr key={"r" + i}><td colSpan={3}>{e.subject} <b>{e.predicate}</b> {e.object}</td><td className="small muted">{e.evidence_quote}</td></tr>)}
      </tbody></table> : <p className="muted">Not extracted yet.</p>)}
      {tab === "history" && <>
        {extraction && <p className="small">Extraction v{extraction.version} · {extraction.model} · {extraction.prompt_version} · ${Number(extraction.cost_usd).toFixed(4)} · {extraction.dropped.length} records dropped by evidence check</p>}
        {content && <p className="small">Content v{content.version} · {content.kind} via {content.method} · {ago(content.fetched_at)}</p>}
        <table><tbody>{data.log.map((l: any, i: number) => <tr key={i}><td>{l.state}</td><td className="small">{l.error_code} {l.detail}</td><td className="small muted">{ago(l.at)}</td></tr>)}
          {data.attempts.map((a: any, i: number) => <tr key={"a" + i}><td>fetch: {a.provider}</td><td className="small">{a.ok ? "ok" : "failed"} {a.error_code}</td><td className="small muted">{ago(a.at)}</td></tr>)}</tbody></table>
      </>}
    </>
  );
}
