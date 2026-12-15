import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import "./styles.css";
import { api, useApi } from "./api";
import { Dashboard } from "./pages/Dashboard";
import { Sources, SourceDetail } from "./pages/Sources";
import { BulkAdd } from "./pages/BulkAdd";
import { Library, ItemDetail } from "./pages/Library";
import { Insights, Collections } from "./pages/Insights";
import { Settings } from "./pages/Settings";

/** Hash router: #/path/123?x=y */
function useRoute() {
  const [hash, setHash] = useState(window.location.hash || "#/");
  useEffect(() => { const f = () => setHash(window.location.hash || "#/"); window.addEventListener("hashchange", f); return () => window.removeEventListener("hashchange", f); }, []);
  const [path, query] = hash.slice(1).split("?");
  return { parts: path.split("/").filter(Boolean), query: new URLSearchParams(query ?? "") };
}

function Login({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ name: "", email: "", password: "" });
  const [err, setErr] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try { await api("/login", { body: f }); window.location.hash = "#/"; onDone(); } catch (x) { setErr(String((x as Error).message)); }
  };
  return (
    <form className="login card" onSubmit={submit}>
      <h1>Content Extractor</h1>
      <input placeholder="Name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required />
      <input placeholder="Work email" type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} required />
      <input placeholder="Team password" type="password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} required />
      <button className="primary">Sign in</button>
      {err && <div className="error">{err}</div>}
    </form>
  );
}

const NAV: [string, string][] = [["", "Dashboard"], ["insights", "Insights"], ["collections", "Collections"], ["library", "Library"], ["sources", "Sources"], ["settings", "Settings"]];

function App() {
  const me = useApi<{ user: any }>("/me");
  const { parts, query } = useRoute();
  if (!me.data) return null;
  if (!me.data.user || parts[0] === "login") return <Login onDone={me.reload} />;
  const [p0, p1] = parts;
  let page: React.ReactNode;
  switch (p0) {
    case undefined: page = <Dashboard />; break;
    case "insights": page = <Insights query={query} />; break;
    case "collections": page = <Collections id={p1 ? Number(p1) : undefined} />; break;
    case "library": page = p1 ? <ItemDetail id={Number(p1)} /> : <Library query={query} />; break;
    case "sources": page = p1 ? <SourceDetail id={Number(p1)} /> : <Sources />; break;
    case "add": page = <BulkAdd />; break;
    case "settings": page = <Settings me={me.data.user} />; break;
    default: page = <p>Not found</p>;
  }
  return (
    <div className="layout">
      <nav className="side">
        <div className="brand">Content Extractor</div>
        {NAV.map(([k, label]) => <a key={k} href={`#/${k}`} className={(p0 ?? "") === k ? "active" : ""}>{label}</a>)}
        <div className="actions"><a className="btn primary" href="#/add">+ Add URLs</a></div>
        <div className="spacer" />
        <div className="small muted" style={{ padding: "0 10px" }}>
          {me.data.user.name} ({me.data.user.role}) · <span style={{ color: "var(--accent)", cursor: "pointer" }} onClick={async () => { await api("/logout", { method: "POST" }); window.location.hash = "#/login"; void me.reload(); }}>sign out</span>
        </div>
      </nav>
      <main>{page}</main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
