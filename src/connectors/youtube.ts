import type { Ctx } from "../ctx.js";
import { getJson, getText, HttpError } from "../ctx.js";
import { parseFeed } from "./feed.js";
import { channelFeed, parseYouTube, playlistFeed, uploadsPlaylist, videoUrl } from "../youtube/ids.js";
import {
  applyMode, DEFAULT_COST_PER_ITEM_USD, postsPerWeek,
  type BackfillMode, type ItemRef, type Resolved, type ResolvedSource, type SourceAnalysis, type SourceConnector,
} from "./types.js";

const toItem = (id: string, title?: string, publishedAt?: Date, author?: string): ItemRef =>
  ({ type: "video", platform: "youtube", externalId: id, url: videoUrl(id), title, publishedAt, author });

/** Find channel id in a channel page's HTML. */
export function channelIdFromHtml(html: string): string | undefined {
  return html.match(/"externalId":"(UC[A-Za-z0-9_-]{22})"/)?.[1]
    ?? html.match(/<meta itemprop="(?:identifier|channelId)" content="(UC[A-Za-z0-9_-]{22})"/)?.[1]
    ?? html.match(/channel_id=(UC[A-Za-z0-9_-]{22})/)?.[1]
    ?? html.match(/"channelId":"(UC[A-Za-z0-9_-]{22})"/)?.[1];
}

async function resolveChannelId(ctx: Ctx, path: string): Promise<string> {
  if (ctx.config.YOUTUBE_API_KEY && path.startsWith("/@")) {
    const r = await getJson(ctx, `https://www.googleapis.com/youtube/v3/channels?part=id&forHandle=${encodeURIComponent(path.slice(1))}&key=${ctx.config.YOUTUBE_API_KEY}`);
    if (r.items?.[0]?.id) return r.items[0].id;
  }
  try {
    const { text } = await getText(ctx, `https://www.youtube.com${path}`, { headers: { cookie: "CONSENT=YES+1" } });
    const id = channelIdFromHtml(text);
    if (id) return id;
  } catch (e) { if (!(e instanceof HttpError)) throw e; }
  const { stdout } = await ctx.exec(ctx.config.YTDLP_PATH, ["--flat-playlist", "--playlist-items", "1", "--print", "channel_id", `https://www.youtube.com${path}/videos`]);
  const id = stdout.trim().split("\n")[0];
  if (/^UC[A-Za-z0-9_-]{22}$/.test(id)) return id;
  throw new Error(`Could not resolve YouTube channel ${path}`);
}

/** List a playlist (newest first for uploads): Data API if key, else yt-dlp flat listing. */
async function listPlaylist(ctx: Ctx, playlistId: string, max = 5000): Promise<ItemRef[]> {
  const key = ctx.config.YOUTUBE_API_KEY;
  if (key) {
    const out: ItemRef[] = []; let page = "";
    do {
      const r = await getJson(ctx, `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails,snippet&maxResults=50&playlistId=${playlistId}&key=${key}${page ? `&pageToken=${page}` : ""}`);
      for (const it of r.items ?? []) out.push(toItem(it.contentDetails.videoId, it.snippet?.title,
        it.contentDetails.videoPublishedAt ? new Date(it.contentDetails.videoPublishedAt) : undefined, it.snippet?.videoOwnerChannelTitle));
      page = r.nextPageToken ?? "";
    } while (page && out.length < max);
    return out;
  }
  const { stdout } = await ctx.exec(ctx.config.YTDLP_PATH, ["--flat-playlist", "-J", "--no-warnings", `https://www.youtube.com/playlist?list=${playlistId}`], { timeoutMs: 300_000 });
  const j = JSON.parse(stdout);
  return (j.entries ?? []).slice(0, max).map((e: any) =>
    toItem(e.id, e.title, e.timestamp ? new Date(e.timestamp * 1000) : undefined, e.channel ?? j.channel));
}

async function readFeed(ctx: Ctx, src: ResolvedSource, state: Record<string, any> = {}) {
  const url = src.type === "youtube_channel" ? channelFeed(src.canonicalRef) : playlistFeed(src.canonicalRef);
  const res = await ctx.fetch(url, { headers: { "user-agent": ctx.config.USER_AGENT, ...(state.etag ? { "if-none-match": state.etag } : {}) }, signal: AbortSignal.timeout(20_000) });
  if (res.status === 304) return { feed: null, etag: state.etag };
  if (!res.ok) throw new HttpError(res.status, url);
  return { feed: parseFeed(await res.text()), etag: res.headers.get("etag") ?? undefined };
}

const listRef = (src: ResolvedSource) => src.type === "youtube_channel" ? uploadsPlaylist(src.canonicalRef) : src.canonicalRef;

export const youtubeConnector: SourceConnector = {
  name: "youtube",
  canHandle: input => !!parseYouTube(input),

  async resolve(ctx, input): Promise<Resolved> {
    const ref = parseYouTube(input)!;
    if (ref.kind === "video") return { item: toItem(ref.id) };
    if (ref.kind === "playlist") {
      const s: ResolvedSource = { type: "youtube_playlist", platform: "youtube", canonicalRef: ref.id, url: `https://www.youtube.com/playlist?list=${ref.id}`, pollIntervalS: 1800 };
      try { s.title = (await readFeed(ctx, s)).feed?.title; } catch { /* title optional */ }
      return { source: s };
    }
    const channelId = ref.kind === "channel_id" ? ref.id : await resolveChannelId(ctx, ref.kind === "channel_handle" ? `/${ref.handle}` : ref.path);
    const s: ResolvedSource = { type: "youtube_channel", platform: "youtube", canonicalRef: channelId, url: `https://www.youtube.com/channel/${channelId}`, pollIntervalS: 1800 };
    try { s.title = (await readFeed(ctx, s)).feed?.title; } catch { /* optional */ }
    return { source: s };
  },

  async analyze(ctx, src): Promise<SourceAnalysis> {
    const { feed } = await readFeed(ctx, src);
    const recent = (feed?.entries ?? []).map(e => toItem(e.videoId!, e.title, e.publishedAt));
    let all: ItemRef[] | null = null;
    try { all = await listPlaylist(ctx, listRef(src)); } catch (e) { ctx.log("youtube listing failed", { error: String(e) }); }
    // yt-dlp flat listings carry no dates: fall back to the RSS dates (then "from" is only the oldest recent video)
    const listed = (all ?? []).map(i => i.publishedAt).filter(Boolean) as Date[];
    const dates = listed.length ? listed : recent.map(i => i.publishedAt).filter(Boolean) as Date[];
    const n = all?.length ?? null;
    return {
      itemsAvailable: n, itemsInFeed: recent.length,
      dateRange: { from: dates.length ? new Date(Math.min(...dates.map(Number))).toISOString() : undefined, to: dates.length ? new Date(Math.max(...dates.map(Number))).toISOString() : undefined },
      postsPerWeek: postsPerWeek(recent.map(i => i.publishedAt!).filter(Boolean)),
      fullTextInFeed: null,
      backfill: all ? { possible: "yes", method: ctx.config.YOUTUBE_API_KEY ? "YouTube Data API" : "yt-dlp listing" }
                    : { possible: "partial", method: "RSS (last ~15 videos)", note: "full listing failed" },
      estimate: { items: n ?? recent.length, costUsd: (n ?? recent.length) * DEFAULT_COST_PER_ITEM_USD, minutes: Math.ceil((n ?? recent.length) * 0.3) },
      latest: recent.slice(0, 3).map(i => ({ title: i.title, url: i.url, publishedAt: i.publishedAt?.toISOString() })),
    };
  },

  async backfill(ctx, src, mode: BackfillMode) {
    if (mode.mode === "none") return [];
    const max = mode.mode === "last" ? mode.n : 5000;
    return applyMode(await listPlaylist(ctx, listRef(src), max), mode);
  },

  async poll(ctx, src, state) {
    const { feed, etag } = await readFeed(ctx, src, state);
    const items = (feed?.entries ?? []).filter(e => e.videoId).map(e => toItem(e.videoId!, e.title, e.publishedAt, e.author));
    return { items, state: { ...state, etag } };
  },
};
