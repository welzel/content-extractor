import { useEffect, useState } from "react";
import { ago, api, useApi } from "../api";

export function Settings({ me }: { me: any }) {
  const s = useApi<any>("/settings");
  const jobs = useApi<any>("/jobs", 15_000);
  const users = useApi<any>("/users");
  const audit = useApi<any>("/audit");
  const [f, setF] = useState({ monthly_budget_eur: 100, extraction_model: "" });
  const [msg, setMsg] = useState("");
  useEffect(() => { if (s.data) setF(s.data.settings); }, [s.data]);
  const admin = me.role === "admin";
  const save = async () => {
    try { await api("/settings", { method: "PATCH", body: { monthly_budget_eur: Number(f.monthly_budget_eur), extraction_model: f.extraction_model } }); setMsg("Saved."); }
    catch (e) { setMsg(String((e as Error).message)); }
  };
  return (
    <>
      <h1>Settings</h1>
      <div className="card">
        <div className="row">
          <label>Monthly budget (EUR) <input type="number" min={0} value={f.monthly_budget_eur} disabled={!admin} onChange={e => setF({ ...f, monthly_budget_eur: Number(e.target.value) })} style={{ width: 90 }} /></label>
          <label>Extraction model (OpenRouter id) <input value={f.extraction_model} disabled={!admin} onChange={e => setF({ ...f, extraction_model: e.target.value })} style={{ width: 280 }} /></label>
          {admin && <button className="primary" onClick={save}>Save</button>} <span className="small muted">{msg}</span>
        </div>
        <p className="small muted">OpenRouter key: {s.data?.env.openrouter ? "set" : "missing"} · YouTube Data API key: {s.data?.env.youtubeApi ? "set" : "not set (yt-dlp listing used)"}{!admin && " · Only admins can change settings."}</p>
      </div>

      <h2>LLM usage, 30 days</h2>
      <table><thead><tr><th>Day</th><th>Purpose</th><th>Calls</th><th>USD</th></tr></thead><tbody>
        {jobs.data?.usage.map((u: any, i: number) => <tr key={i}><td>{u.day}</td><td>{u.purpose}</td><td>{u.calls}</td><td>{u.usd.toFixed(4)}</td></tr>)}</tbody></table>

      <h2>Transcript providers, 7 days</h2>
      <table><thead><tr><th>Provider</th><th>Success</th></tr></thead><tbody>
        {jobs.data?.providers.map((p: any) => <tr key={p.provider}><td>{p.provider}</td><td>{p.ok} / {p.total}</td></tr>)}</tbody></table>

      <h2>Jobs</h2>
      <div className="row">{jobs.data?.counts.map((c: any, i: number) => <span key={i} className="pill">{c.kind} · {c.status}: {c.n}</span>)}</div>
      {jobs.data?.dead.length > 0 && <table style={{ marginTop: 10 }}><thead><tr><th>Dead job</th><th>Error</th><th>When</th></tr></thead><tbody>
        {jobs.data.dead.map((j: any) => <tr key={j.id}><td>{j.kind} {JSON.stringify(j.payload)}</td><td className="small">{j.last_error?.slice(0, 200)}</td><td className="small muted">{ago(j.finished_at)}</td></tr>)}</tbody></table>}

      <h2>Users</h2>
      <table><tbody>{users.data?.users.map((u: any) => (
        <tr key={u.id}><td>{u.name}</td><td>{u.email}</td><td>
          {admin && u.id !== me.id ? <select value={u.role} onChange={e => api(`/users/${u.id}`, { method: "PATCH", body: { role: e.target.value } }).then(users.reload)}><option>member</option><option>admin</option></select> : u.role}
        </td></tr>))}</tbody></table>

      <h2>Audit log</h2>
      <table><tbody>{audit.data?.entries.slice(0, 50).map((a: any) => <tr key={a.id}><td className="small">{a.name ?? "system"}</td><td className="small">{a.action} {a.target_type} {a.target_id}</td><td className="small muted">{JSON.stringify(a.after)?.slice(0, 100)}</td><td className="small muted">{ago(a.at)}</td></tr>)}</tbody></table>
    </>
  );
}
