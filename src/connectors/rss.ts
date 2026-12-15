import type { Ctx } from "../ctx.js";
import { getJson, getText, HttpError } from "../ctx.js";
import { discoverFeedLinks, parseFeed, type Feed, type FeedEntry } from "./feed.js";
import {
  applyMode, DEFAULT_COST_PER_ITEM_USD, postsPerWeek,
  type ItemRef, type Platform, type Resolved, type ResolvedSource, type SourceAnalysis, type SourceConnector,
} from "./types.js";

/** Canonical URL: no fragment, no tracking params, no trailing slash. */
export function canonicalUrl(u: string): string {
  try {
    const url = new URL(u);
    url.hash = "";
    for (const k of [...url.searchParams.keys()]) if (/^(utm_|ref$|source$|r$|fbclid$|gclid$|mc_)/.test(k)) url.searchParams.delete(k);
    url.hostname = url.hostname.toLowerCase();
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) url.pathname = url.pathname.replace(/\/+$/, "");
    return url.toString();
  } catch { return u; }
}

export function platformOf(url: string, feed?: Feed, html?: string): Platform {
  const h = (() => { try { return new URL(url).hostname; } catch { return ""; } })();
  if (h.endsWith("substack.com") || /substack/i.test(feed?.generator ?? "") || /substackcdn\.com/.test(html ?? "")) return "substack";
  if (h === "medium.com" || h.endsWith(".medium.com")) return "medium";
  return "blog";
}

/** Map known platform URLs straight to their feed URL. */
export function knownFeedUrl(input: string): string | undefined {
  let u: URL; try { u = new URL(input); } catch { return; }
  if (u.hostname.endsWith(".substack.com")) return `${u.origin}/feed`;
  if (u.hostname === "medium.com") {
    const p = u.pathname.split("/").filter(Boolean);
    if (p[0] === "feed") return u.toString();
    if (p[0] === "tag" && p[1]) return `https://medium.com/feed/tag/${p[1]}`;
    if (p.length === 1) return `https://medium.com/feed/${p[0]}`;      // @user or publication
  }
  if (u.hostname.endsWith(".medium.com") && u.pathname.split("/").filter(Boolean).length === 0) return `${u.origin}/feed`;
  return;
}

const entryToItem = (e: FeedEntry, platform: Platform): ItemRef => ({
  type: "article", platform, externalId: canonicalUrl(e.url), url: e.url, title: e.title, author: e.author,
  publishedAt: e.publishedAt, feedContentHtml: e.contentHtml, feedSummaryHtml: e.summaryHtml,
});

const looksLikeArticle = (url: string) => { try { return new URL(url).pathname.split("/").filter(Boolean).length >= 1; } catch { return false; } };

async function loadFeed(ctx: Ctx, feedUrl: string) {
  const { text } = await getText(ctx, feedUrl, { headers: { accept: "application/rss+xml, application/atom+xml, application/xml, application/json, */*" } });
  return parseFeed(text);
}

/** Substack archive API (unofficial): newest first. */
async function substackArchive(ctx: Ctx, origin: string, max: number): Promise<ItemRef[]> {
  const out: ItemRef[] = [];
  for (let offset = 0; offset < max; offset += 50) {
    const page = await getJson<any[]>(ctx, `${origin}/api/v1/archive?sort=new&offset=${offset}&limit=50`);
    if (!page.length) break;
    for (const p of page) out.push({
      type: "article", platform: "substack", externalId: canonicalUrl(p.canonical_url), url: p.canonical_url,
      title: p.title, publishedAt: p.post_date ? new Date(p.post_date) : undefined,
    });
    if (page.length < 50) break;
  }
  return out.slice(0, max);
}

export const rssConnector: SourceConnector = {
  name: "rss",
  canHandle: input => /^https?:\/\//i.test(input.trim()),

  async resolve(ctx, input): Promise<Resolved> {
    const url = input.trim();
    const known = knownFeedUrl(url);
    const asFeed = (feedUrl: string, feed: Feed, html?: string): Resolved => {
      const platform = platformOf(feedUrl, feed, html);
      return { source: { type: "rss", platform, canonicalRef: canonicalUrl(feedUrl), title: feed.title, url: feed.link ?? url, pollIntervalS: 3600 } };
    };
    if (known) return asFeed(known, await loadFeed(ctx, known));

    const { text, finalUrl } = await getText(ctx, url);
    try { return asFeed(finalUrl, parseFeed(text)); } catch { /* not a feed: HTML */ }

    // An article page (has a path) is a single item; the site root is a source.
    const links = discoverFeedLinks(text, finalUrl);
    const isRoot = !looksLikeArticle(finalUrl);
    if (isRoot) {
      const candidates = [...links, new URL("/feed", finalUrl).toString(), new URL("/rss.xml", finalUrl).toString(), new URL("/atom.xml", finalUrl).toString(), new URL("/index.xml", finalUrl).toString()];
      for (const c of candidates) {
        try { return asFeed(c, await loadFeed(ctx, c), text); } catch { /* try next */ }
      }
      throw new Error("No feed found for this site. Add single articles by URL instead.");
    }
    return { item: { type: "article", platform: platformOf(finalUrl, undefined, text), externalId: canonicalUrl(finalUrl), url: finalUrl,
      title: text.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() } };
  },

  async analyze(ctx, src): Promise<SourceAnalysis> {
    const feed = await loadFeed(ctx, src.canonicalRef);
    const items = feed.entries.map(e => entryToItem(e, src.platform));
    const dates = items.map(i => i.publishedAt).filter(Boolean) as Date[];
    const fullText = items.length ? items.filter(i => (i.feedContentHtml ?? "").length > 2000).length / items.length > 0.6 : null;
    let available: number | null = items.length;
    let backfill: SourceAnalysis["backfill"];
    if (src.platform === "substack") {
      try {
        const n = (await substackArchive(ctx, new URL(src.canonicalRef).origin, 2000)).length;
        if (!n) throw new Error("empty archive");
        available = Math.max(n, items.length);
        backfill = { possible: "yes", method: "Substack archive (unofficial endpoint)" };
      } catch { backfill = { possible: "partial", method: "feed only", note: "archive endpoint not reachable" }; }
    } else if (src.platform === "medium") {
      backfill = { possible: "no", method: "feed only (~10 latest)", note: "Medium has no archive access" };
    } else {
      backfill = { possible: "partial", method: "feed only", note: "sitemap backfill planned (stage 3)" };
    }
    const n = available ?? items.length;
    return {
      itemsAvailable: available, itemsInFeed: items.length,
      dateRange: { from: dates.length ? new Date(Math.min(...dates.map(Number))).toISOString() : undefined, to: dates.length ? new Date(Math.max(...dates.map(Number))).toISOString() : undefined },
      postsPerWeek: postsPerWeek(dates), fullTextInFeed: fullText, backfill,
      estimate: { items: n, costUsd: n * DEFAULT_COST_PER_ITEM_USD, minutes: Math.ceil(n * 0.2) },
      latest: items.slice(0, 3).map(i => ({ title: i.title, url: i.url, publishedAt: i.publishedAt?.toISOString() })),
    };
  },

  async backfill(ctx, src, mode) {
    if (mode.mode === "none") return [];
    if (src.platform === "substack") {
      try {
        const archived = await substackArchive(ctx, new URL(src.canonicalRef).origin, mode.mode === "last" ? mode.n : 5000);
        if (archived.length) {
          // feed entries carry full content: prefer them where both exist
          const feed = await loadFeed(ctx, src.canonicalRef).catch(() => undefined);
          const byId = new Map((feed?.entries ?? []).map(e => [canonicalUrl(e.url), entryToItem(e, "substack")]));
          return applyMode(archived.map(a => byId.get(a.externalId) ?? a), mode);
        }
      } catch (e) { ctx.log("substack archive failed, using feed", { error: String(e) }); }
    }
    const feed = await loadFeed(ctx, src.canonicalRef);
    const items = feed.entries.map(e => entryToItem(e, src.platform)).sort((a, b) => +(b.publishedAt ?? 0) - +(a.publishedAt ?? 0));
    return applyMode(items, mode);
  },

  async poll(ctx, src, state) {
    const headers: Record<string, string> = { "user-agent": ctx.config.USER_AGENT };
    if (state.etag) headers["if-none-match"] = state.etag;
    if (state.lastModified) headers["if-modified-since"] = state.lastModified;
    const res = await ctx.fetch(src.canonicalRef, { headers, signal: AbortSignal.timeout(20_000) });
    if (res.status === 304) return { items: [], state };
    if (!res.ok) throw new HttpError(res.status, src.canonicalRef);
    const feed = parseFeed(await res.text());
    return {
      items: feed.entries.map(e => entryToItem(e, src.platform)),
      state: { etag: res.headers.get("etag") ?? undefined, lastModified: res.headers.get("last-modified") ?? undefined },
    };
  },
};

