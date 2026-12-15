import type { Ctx } from "../ctx.js";

export type Platform = "youtube" | "blog" | "substack" | "medium";

export interface ResolvedSource {
  type: "youtube_channel" | "youtube_playlist" | "rss";
  platform: Platform;
  canonicalRef: string;          // channel id, playlist id, or feed URL
  title?: string;
  url: string;                   // human-facing URL
  pollIntervalS: number;
  meta?: Record<string, unknown>;
}

export interface ItemRef {
  type: "video" | "article";
  platform: Platform;
  externalId: string;            // video id or canonical URL
  url: string;
  title?: string;
  author?: string;
  publishedAt?: Date;
  feedContentHtml?: string;
  feedSummaryHtml?: string;
}

export type BackfillMode =
  | { mode: "none" } | { mode: "last"; n: number } | { mode: "since"; since: string } | { mode: "all" };

export interface SourceAnalysis {
  itemsAvailable: number | null;       // null = unknown
  itemsInFeed: number;
  dateRange: { from?: string; to?: string };
  postsPerWeek: number | null;
  fullTextInFeed: boolean | null;
  backfill: { possible: "yes" | "partial" | "no"; method: string; note?: string };
  estimate: { items: number; costUsd: number; minutes: number };   // for "all available"
  latest: { title?: string; url: string; publishedAt?: string }[];
}

/** Result of resolving user input: a source (feed-like) or a single item. */
export type Resolved = { source: ResolvedSource } | { item: ItemRef };

export interface SourceConnector {
  name: string;
  canHandle(input: string): boolean;
  resolve(ctx: Ctx, input: string): Promise<Resolved>;
  analyze(ctx: Ctx, src: ResolvedSource): Promise<SourceAnalysis>;
  backfill(ctx: Ctx, src: ResolvedSource, mode: BackfillMode): Promise<ItemRef[]>;
  poll(ctx: Ctx, src: ResolvedSource, state: Record<string, any>): Promise<{ items: ItemRef[]; state: Record<string, any> }>;
}

export const DEFAULT_COST_PER_ITEM_USD = 0.002;

/** posts/week from a list of dates (null if < 2 dates). */
export function postsPerWeek(dates: Date[]): number | null {
  const ds = dates.filter(Boolean).map(d => +d).sort((a, b) => a - b);
  if (ds.length < 2) return null;
  const weeks = (ds[ds.length - 1] - ds[0]) / (7 * 864e5);
  return weeks > 0 ? Math.round((ds.length - 1) / weeks * 10) / 10 : null;
}

export function applyMode(items: ItemRef[], mode: BackfillMode): ItemRef[] {
  // items are expected newest first
  switch (mode.mode) {
    case "none": return [];
    case "last": return items.slice(0, mode.n);
    case "since": { const s = new Date(mode.since); return items.filter(i => !i.publishedAt || i.publishedAt >= s); }
    case "all": return items;
  }
}
