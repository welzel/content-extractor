import type { Ctx } from "../ctx.js";
import { fmt, type Segment } from "../youtube/transcript.js";

const srtTime = (s: number) => { const ms = Math.round(s * 1000); const h = Math.floor(ms / 3.6e6), m = Math.floor(ms % 3.6e6 / 6e4), sec = Math.floor(ms % 6e4 / 1000), r = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")},${String(r).padStart(3, "0")}`; };

export async function exportItem(ctx: Ctx, id: number, format: string, timestamps: boolean) {
  const item = await ctx.db.one("SELECT * FROM items WHERE id=$1", [id]);
  const content = await ctx.db.one("SELECT * FROM item_content WHERE item_id=$1 ORDER BY version DESC LIMIT 1", [id]);
  if (!item || !content) return;
  const ex = await ctx.db.one("SELECT result, model, created_at FROM extractions WHERE item_id=$1 ORDER BY version DESC LIMIT 1", [id]);
  const segs: Segment[] | null = content.segments;
  const slug = (item.title ?? `item-${id}`).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || `item-${id}`;
  const body = timestamps ? content.markdown : content.markdown.replace(/^\[\d+(:\d{2}){1,2}\] /gm, "");
  switch (format) {
    case "md": {
      const head = [`# ${item.title ?? "Untitled"}`, "", `- Source: ${item.canonical_url}`, `- Author: ${item.author ?? "unknown"}`,
        `- Published: ${item.published_at ? new Date(item.published_at).toISOString().slice(0, 10) : "unknown"}`];
      const x = ex?.result;
      const insights = x ? ["", "## Core insight", "", x.core_insight, "", "## Core action", "", x.core_action, "", "## Summary", "", x.summary,
        ...(x.insights.length ? ["", "## Insights", "", ...x.insights.map((i: any) => `- ${i.text} (actionability ${i.actionability})`)] : [])] : [];
      return { body: [...head, ...insights, "", "## Content", "", body].join("\n"), type: "text/markdown; charset=utf-8", filename: `${slug}.md` };
    }
    case "txt": return { body: body.replace(/!\[[^\]]*\]\([^)]*\)/g, ""), type: "text/plain; charset=utf-8", filename: `${slug}.txt` };
    case "json": return { body: JSON.stringify({ item: { ...item, meta: undefined, search: undefined }, content: { kind: content.kind, markdown: content.markdown, segments: segs }, extraction: ex }, null, 2), type: "application/json", filename: `${slug}.json` };
    case "srt": if (!segs) return;
      return { body: segs.map((s, i) => `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.start + s.dur)}\n${s.text}\n`).join("\n"), type: "application/x-subrip", filename: `${slug}.srt` };
    case "vtt": if (!segs) return;
      return { body: "WEBVTT\n\n" + segs.map(s => `${srtTime(s.start).replace(",", ".")} --> ${srtTime(s.start + s.dur).replace(",", ".")}\n${s.text}\n`).join("\n"), type: "text/vtt", filename: `${slug}.vtt` };
    default: return;
  }
}
export { fmt };
