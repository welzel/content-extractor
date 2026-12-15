import { useState } from "react";
import { api, stateClass, useApi } from "../api";

const STATUS_LABEL: Record<string, string> = { new: "new", duplicate_in_list: "duplicate in list", in_library: "already in library", invalid: "invalid", unsupported: "unsupported" };

export function BulkAdd() {
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<any>(null);
  const [batchId, setBatchId] = useState<number | null>(null);
  const [err, setErr] = useState("");
  const progress = useApi<any>(batchId ? `/batches/${batchId}` : null, 5000);

  const doPreview = async () => {
    setErr("");
    try { setPreview(await api("/batches", { body: { text } })); } catch (e) { setErr(String((e as Error).message)); }
  };
  const confirmIt = async () => { await api(`/batches/${preview.id}/confirm`, { body: {} }); setBatchId(preview.id); };
  const newCount = preview?.lines.filter((l: any) => l.status === "new").length ?? 0;
  const itemCount = preview?.lines.filter((l: any) => l.status === "new" && l.kind !== "source").length ?? 0;

  if (batchId && progress.data) {
    const items = progress.data.items;
    const by = (s: string[]) => items.filter((i: any) => s.includes(i.state)).length;
    return (
      <>
        <h1>Batch {batchId}</h1>
        <p>{items.length} items: {by(["extracted"])} done, {by(["queued", "fetching", "fetched", "extracting"])} in progress, {by(["failed"])} failed, {by(["no_content", "skipped", "duplicate"])} without content.
          {" "}Sources from this batch appear under <a href="#/sources">Sources</a> and need a backfill choice.</p>
        {by(["failed"]) > 0 && <button onClick={() => api(`/batches/${batchId}/retry`, { body: {} }).then(progress.reload)}>Retry failed</button>}
        <table style={{ marginTop: 12 }}><thead><tr><th>Item</th><th>State</th></tr></thead><tbody>
          {items.map((i: any) => <tr key={i.id}><td><a href={`#/library/${i.id}`}>{i.title ?? i.canonical_url}</a>{i.last_error && <div className="small muted">{i.last_error.slice(0, 160)}</div>}</td><td><span className={`pill ${stateClass(i.state)}`}>{i.state}</span></td></tr>)}
        </tbody></table>
      </>
    );
  }

  return (
    <>
      <h1>Add URLs</h1>
      <p className="muted small">One URL per line: YouTube videos, channels and playlists, articles, blogs, Substack and Medium. Channels, playlists and feeds become sources.</p>
      <textarea rows={12} value={text} onChange={e => { setText(e.target.value); setPreview(null); }} placeholder={"https://www.youtube.com/watch?v=...\nhttps://example.substack.com\nhttps://blog.example.com/2026/12/post"} />
      <div className="row" style={{ margin: "10px 0" }}>
        <button onClick={doPreview} disabled={!text.trim()}>Preview</button>
        {preview && <button className="primary" onClick={confirmIt} disabled={!newCount}>Add {newCount} {newCount === 1 ? "line" : "lines"}</button>}
        {preview && <span className="small muted">≈ ${(itemCount * 0.002).toFixed(2)} extraction cost for {itemCount} {itemCount === 1 ? "item" : "items"} (sources: estimate after analysis)</span>}
        {err && <span className="error">{err}</span>}
      </div>
      {preview && (
        <table><thead><tr><th>Line</th><th>Type</th><th>Status</th></tr></thead><tbody>
          {preview.lines.map((l: any, i: number) => (
            <tr key={i}><td className="small">{l.input}{l.title && <div className="muted">{l.title}</div>}</td><td className="small">{l.detail ?? "-"}</td>
              <td><span className={`pill ${l.status === "new" ? "ok" : l.status === "invalid" || l.status === "unsupported" ? "bad" : ""}`}>{STATUS_LABEL[l.status]}</span></td></tr>))}
        </tbody></table>)}
    </>
  );
}
