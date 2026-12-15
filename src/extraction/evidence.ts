import type { ExtractionT } from "./schema.js";

const norm = (s: string) => s.toLowerCase()
  .replace(/\[\d{1,2}(:\d{2}){1,2}\]/g, " ")      // transcript markers
  .replace(/[‘’“”"'`´]/g, "")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Does the quote appear in the content? Exact match after normalization, or
 * (for long quotes, to tolerate small LLM slips) 90 % of its 6-word windows found.
 */
export function quoteFound(quote: string, normContent: string): boolean {
  const q = norm(quote);
  if (q.length < 8) return false;
  if (normContent.includes(q)) return true;
  const w = q.split(" ");
  if (w.length < 10) return false;
  let hits = 0, total = 0;
  for (let i = 0; i + 6 <= w.length; i += 3) { total++; if (normContent.includes(w.slice(i, i + 6).join(" "))) hits++; }
  return total > 0 && hits / total >= 0.9;
}

/** Apply the evidence rule: drop every record whose evidence_quote is not in the content. */
export function applyEvidenceRule(x: ExtractionT, content: string) {
  const nc = norm(content);
  const dropped: { kind: string; record: unknown }[] = [];
  const keep = <T extends { evidence_quote: string }>(kind: string, list: T[]) =>
    list.filter(r => quoteFound(r.evidence_quote, nc) || (dropped.push({ kind, record: r }), false));
  const result: ExtractionT = {
    ...x,
    insights: keep("insight", x.insights),
    hypotheses: keep("hypothesis", x.hypotheses),
    processes: keep("process", x.processes),
    claims: keep("claim", x.claims),
    entities: keep("entity", x.entities),
    relations: keep("relation", x.relations),
    quotes: x.quotes.filter(q => quoteFound(q.text, nc) || (dropped.push({ kind: "quote", record: q }), false)),
    topics: x.topics.map(t => ({ label: t.label.toLowerCase().trim(), weight: t.weight })),
  };
  return { result, dropped };
}
