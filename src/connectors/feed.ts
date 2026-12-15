import { XMLParser } from "fast-xml-parser";

export interface FeedEntry {
  id: string;
  url: string;
  title?: string;
  author?: string;
  publishedAt?: Date;
  contentHtml?: string;      // full content if present (content:encoded / atom content)
  summaryHtml?: string;
  videoId?: string;          // YouTube feeds
}
export interface Feed { title?: string; link?: string; generator?: string; entries: FeedEntry[] }

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", textNodeName: "#text", cdataPropName: false as any, processEntities: true });
const arr = <T>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
const txt = (x: any): string | undefined => (x == null ? undefined : typeof x === "object" ? (x["#text"] ?? undefined)?.toString() : String(x));
const date = (s?: string) => { if (!s) return; const d = new Date(s); return isNaN(+d) ? undefined : d; };

/** Parse RSS 2.0, Atom (incl. YouTube) or JSON Feed. Throws if not a feed. */
export function parseFeed(body: string): Feed {
  const t = body.trimStart();
  if (t.startsWith("{")) {
    const j = JSON.parse(t);
    if (!String(j.version ?? "").includes("jsonfeed")) throw new Error("not a feed");
    return {
      title: j.title, link: j.home_page_url,
      entries: (j.items ?? []).map((i: any) => ({
        id: String(i.id ?? i.url), url: i.url ?? i.external_url, title: i.title,
        author: i.authors?.[0]?.name ?? i.author?.name, publishedAt: date(i.date_published),
        contentHtml: i.content_html, summaryHtml: i.summary,
      })),
    };
  }
  const x = parser.parse(t);
  if (x.rss?.channel) {
    const c = x.rss.channel;
    return {
      title: txt(c.title), link: txt(arr(c.link)[0]), generator: txt(c.generator),
      entries: arr(c.item).map((i: any) => {
        const link = txt(i.link) ?? txt(i.guid);
        return {
          id: txt(i.guid) ?? link ?? txt(i.title) ?? "",
          url: link ?? "",
          title: txt(i.title),
          author: txt(i["dc:creator"]) ?? txt(i.author),
          publishedAt: date(txt(i.pubDate) ?? txt(i["dc:date"])),
          contentHtml: txt(i["content:encoded"]),
          summaryHtml: txt(i.description),
        };
      }),
    };
  }
  if (x.feed) {
    const f = x.feed;
    const altLink = (l: any) => { const ls = arr(l); return (ls.find((k: any) => !k["@rel"] || k["@rel"] === "alternate") ?? ls[0])?.["@href"]; };
    return {
      title: txt(f.title), link: altLink(f.link), generator: txt(f.generator),
      entries: arr(f.entry).map((e: any) => ({
        id: txt(e.id) ?? altLink(e.link),
        url: altLink(e.link),
        title: txt(e.title),
        author: txt(arr(e.author)[0]?.name),
        publishedAt: date(txt(e.published) ?? txt(e.updated)),
        contentHtml: txt(e.content),
        summaryHtml: txt(e.summary) ?? txt(e["media:group"]?.["media:description"]),
        videoId: txt(e["yt:videoId"]),
      })),
    };
  }
  throw new Error("not a feed");
}

/** Find feed links in an HTML page (<link rel="alternate" type="application/rss+xml">). */
export function discoverFeedLinks(html: string, baseUrl: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/rel=["']?alternate/i.test(tag)) continue;
    if (!/type=["']?application\/(rss|atom|feed)\+(xml|json)|type=["']?application\/json/i.test(tag)) continue;
    const href = tag.match(/href=["']([^"']+)["']/i)?.[1];
    if (href) try { out.push(new URL(href, baseUrl).toString()); } catch { /* skip */ }
  }
  return [...new Set(out)];
}
