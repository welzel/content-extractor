import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx } from "../ctx.js";
import { videoUrl } from "./ids.js";

export interface Segment { start: number; dur: number; text: string }
export interface VideoMeta {
  id: string; title?: string; channelId?: string; channelTitle?: string;
  publishedAt?: Date; durationS?: number; isLive?: boolean; isShort?: boolean; description?: string;
}
export interface TranscriptResult { meta: VideoMeta; segments: Segment[] | null; language?: string; provider: string }

/** Normalized failure reasons (spec: NoCaptions | Disabled | Unavailable | Blocked | RateLimited | Unknown). */
export class TranscriptError extends Error {
  constructor(public code: "no_captions" | "unavailable" | "blocked" | "rate_limited" | "unknown", msg: string) { super(msg); }
}

export interface TranscriptProvider { name: string; fetch(ctx: Ctx, videoId: string, lang: string): Promise<TranscriptResult> }

/** json3 caption format -> segments (shared by providers). */
export function parseJson3(body: string): Segment[] {
  const j = JSON.parse(body);
  const out: Segment[] = [];
  for (const ev of j.events ?? []) {
    if (!ev.segs) continue;
    const text = ev.segs.map((s: any) => s.utf8 ?? "").join("").replace(/\s+/g, " ").trim();
    if (!text) continue;
    out.push({ start: (ev.tStartMs ?? 0) / 1000, dur: (ev.dDurationMs ?? 0) / 1000, text });
  }
  return out;
}

const ytdlpDate = (d?: string) => (d && /^\d{8}$/.test(d) ? new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T00:00:00Z`) : undefined);

export function metaFromYtdlp(info: any): VideoMeta {
  return {
    id: info.id, title: info.title, channelId: info.channel_id, channelTitle: info.channel ?? info.uploader,
    publishedAt: info.timestamp ? new Date(info.timestamp * 1000) : ytdlpDate(info.upload_date),
    durationS: info.duration, isLive: info.live_status === "is_live" || info.live_status === "was_live",
    isShort: typeof info.webpage_url === "string" && info.webpage_url.includes("/shorts/") || (info.duration ?? 999) <= 60,
    description: info.description,
  };
}

/** Provider 1: yt-dlp binary. Writes info.json + auto captions (json3) to a temp dir. */
export const ytdlpProvider: TranscriptProvider = {
  name: "yt-dlp",
  async fetch(ctx, videoId, lang) {
    const dir = await mkdtemp(join(tmpdir(), "yt-"));
    try {
      try {
        await ctx.exec(ctx.config.YTDLP_PATH, [
          "--skip-download", "--write-info-json", "--write-auto-subs",
          "--sub-langs", `${lang},${lang}-orig`, "--sub-format", "json3",
          "--no-warnings", "--no-progress", "-o", join(dir, "%(id)s.%(ext)s"), videoUrl(videoId),
        ], { timeoutMs: 180_000 });
      } catch (e: any) {
        const err = String(e?.stderr ?? e?.message ?? e);
        if (/Sign in to confirm|bot|HTTP Error 403/i.test(err)) throw new TranscriptError("blocked", err.slice(0, 500));
        if (/HTTP Error 429/i.test(err)) throw new TranscriptError("rate_limited", err.slice(0, 500));
        if (/Video unavailable|Private video|removed|members-only/i.test(err)) throw new TranscriptError("unavailable", err.slice(0, 500));
        throw new TranscriptError("unknown", err.slice(0, 500));
      }
      const files = await readdir(dir);
      const infoFile = files.find(f => f.endsWith(".info.json"));
      if (!infoFile) throw new TranscriptError("unknown", "yt-dlp wrote no info.json");
      const info = JSON.parse(await readFile(join(dir, infoFile), "utf8"));
      const subFile = files.find(f => f.endsWith(".json3"));
      const segments = subFile ? parseJson3(await readFile(join(dir, subFile), "utf8")) : null;
      return { meta: metaFromYtdlp(info), segments: segments?.length ? segments : null, language: lang, provider: "yt-dlp" };
    } finally { await rm(dir, { recursive: true, force: true }); }
  },
};

/** Provider 2: youtubei.js (InnerTube). */
export const youtubeiProvider: TranscriptProvider = {
  name: "youtubei.js",
  async fetch(_ctx, videoId, lang) {
    const { Innertube } = await import("youtubei.js");
    const yt = await Innertube.create({ lang, retrieve_player: false });
    let info: any;
    try { info = await yt.getInfo(videoId); }
    catch (e: any) { throw new TranscriptError(/unavailable|private/i.test(e?.message) ? "unavailable" : "unknown", String(e?.message)); }
    const b = info.basic_info ?? {};
    const meta: VideoMeta = {
      id: videoId, title: b.title, channelId: b.channel_id, channelTitle: b.author, durationS: b.duration,
      isLive: !!b.is_live, description: b.short_description,
      publishedAt: info.primary_info?.published?.text ? new Date(info.primary_info.published.text) : undefined,
    };
    try {
      const t = await info.getTranscript();
      const segs = t?.transcript?.content?.body?.initial_segments ?? [];
      const segments: Segment[] = segs
        .filter((s: any) => s.snippet?.text)
        .map((s: any) => ({ start: Number(s.start_ms) / 1000, dur: (Number(s.end_ms) - Number(s.start_ms)) / 1000, text: String(s.snippet.text).replace(/\s+/g, " ").trim() }));
      return { meta, segments: segments.length ? segments : null, language: lang, provider: "youtubei.js" };
    } catch (e: any) {
      if (/Transcript panel not found|not available/i.test(e?.message ?? "")) return { meta, segments: null, language: lang, provider: "youtubei.js" };
      throw new TranscriptError("unknown", String(e?.message));
    }
  },
};

export const defaultProviders: TranscriptProvider[] = [ytdlpProvider, youtubeiProvider];

/**
 * Try providers in order. A provider returning "no captions" is trusted only if another
 * provider does not find captions either. Every attempt is reported via onAttempt.
 */
export async function fetchTranscript(
  ctx: Ctx, videoId: string, lang = "en",
  providers = defaultProviders,
  onAttempt: (provider: string, ok: boolean, code?: string) => Promise<void> = async () => {},
): Promise<TranscriptResult> {
  let lastErr: TranscriptError | undefined;
  let noCaptions: TranscriptResult | undefined;
  for (const p of providers) {
    try {
      const r = await p.fetch(ctx, videoId, lang);
      await onAttempt(p.name, true, r.segments ? undefined : "no_captions");
      if (r.segments) return r;
      noCaptions ??= r;
    } catch (e) {
      const err = e instanceof TranscriptError ? e : new TranscriptError("unknown", String(e));
      await onAttempt(p.name, false, err.code);
      if (err.code === "unavailable") throw err;
      lastErr = err;
    }
  }
  if (noCaptions) return noCaptions;
  throw lastErr ?? new TranscriptError("unknown", "no provider");
}

export const segmentsToMarkdown = (segs: Segment[]) => {
  // paragraphs of ~60 s, each starting with a [mm:ss] marker
  const out: string[] = []; let buf: string[] = []; let start = 0;
  for (const s of segs) {
    if (buf.length && s.start - start >= 60) { out.push(`[${fmt(start)}] ${buf.join(" ")}`); buf = []; }
    if (!buf.length) start = s.start;
    buf.push(s.text);
  }
  if (buf.length) out.push(`[${fmt(start)}] ${buf.join(" ")}`);
  return out.join("\n\n");
};
export const fmt = (sec: number) => {
  const s = Math.floor(sec), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return (h ? `${h}:${String(m).padStart(2, "0")}` : `${m}`) + `:${String(r).padStart(2, "0")}`;
};
