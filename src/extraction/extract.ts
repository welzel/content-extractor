import type { Ctx } from "../ctx.js";
import { chat } from "../llm/openrouter.js";
import { applyEvidenceRule } from "./evidence.js";
import { Extraction, extractionJsonSchema, PROMPT_VERSION, REDUCE_PROMPT, SYSTEM_PROMPT, type ExtractionT } from "./schema.js";

const CHUNK_CHARS = 60_000;          // ~15k tokens per chunk
const OVERLAP = 1_000;

export function chunk(text: string, size = CHUNK_CHARS, overlap = OVERLAP): string[] {
  if (text.length <= size) return [text];
  const out: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    const para = text.lastIndexOf("\n\n", end);
    if (end < text.length && para > start + size / 2) end = para;   // cut at a paragraph
    out.push(text.slice(start, end));
    if (end >= text.length) break;
    start = end - overlap;
  }
  return out;
}

function parse(content: string): ExtractionT {
  const raw = content.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  return Extraction.parse(JSON.parse(raw));
}

async function call(ctx: Ctx, system: string, user: string, ref: string, purpose: string) {
  const r = await chat(ctx, { messages: [{ role: "system", content: system }, { role: "user", content: user }], schema: { name: "extraction", schema: extractionJsonSchema }, purpose, ref });
  try { return { x: parse(r.content), r }; }
  catch (e) {
    // one repair attempt: ask the model to fix its own JSON
    const fix = await chat(ctx, { messages: [
      { role: "system", content: "Return only valid JSON matching the schema. Fix the following output." },
      { role: "user", content: `Error: ${String(e).slice(0, 500)}\n\nOutput:\n${r.content.slice(0, 60_000)}` },
    ], schema: { name: "extraction", schema: extractionJsonSchema }, purpose: purpose + ":repair", ref });
    return { x: parse(fix.content), r: { ...fix, costUsd: fix.costUsd + r.costUsd } };
  }
}

export interface ItemForExtraction { id: number; title?: string | null; author?: string | null; type: string; platform: string; url: string; markdown: string }

/** Extract (map-reduce for long content), then apply the evidence rule against the full content. */
export async function extractItem(ctx: Ctx, item: ItemForExtraction) {
  const header = `Title: ${item.title ?? "(none)"}\nAuthor / channel: ${item.author ?? "(unknown)"}\nType: ${item.type} (${item.platform})\nURL: ${item.url}\n\nCONTENT:\n`;
  const parts = chunk(item.markdown);
  const ref = `item:${item.id}`;
  let cost = 0, model = "";
  let x: ExtractionT;
  if (parts.length === 1) {
    const { x: one, r } = await call(ctx, SYSTEM_PROMPT, header + parts[0], ref, "extract");
    x = one; cost += r.costUsd; model = r.model;
  } else {
    const partials: ExtractionT[] = [];
    for (const [i, p] of parts.entries()) {
      const { x: px, r } = await call(ctx, SYSTEM_PROMPT, `${header}[chunk ${i + 1} of ${parts.length}]\n${p}`, ref, "extract:map");
      partials.push(px); cost += r.costUsd; model = r.model;
    }
    const { x: merged, r } = await call(ctx, SYSTEM_PROMPT + "\n\n" + REDUCE_PROMPT, header.replace("CONTENT:\n", "") + "PARTIAL EXTRACTIONS:\n" + JSON.stringify(partials), ref, "extract:reduce");
    x = merged; cost += r.costUsd;
  }
  const { result, dropped } = applyEvidenceRule(x, item.markdown);
  return { result, dropped, costUsd: cost, model, promptVersion: PROMPT_VERSION, chunks: parts.length };
}
