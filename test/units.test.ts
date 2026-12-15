import { describe, it, expect } from "vitest";
import { parseYouTube } from "../src/youtube/ids.js";
import { parseFeed, discoverFeedLinks } from "../src/connectors/feed.js";
import { canonicalUrl, knownFeedUrl, platformOf } from "../src/connectors/rss.js";
import { quoteFound, applyEvidenceRule } from "../src/extraction/evidence.js";
import { chunk } from "../src/extraction/extract.js";
import { parseJson3, segmentsToMarkdown, fmt } from "../src/youtube/transcript.js";
import { extractArticle, detectPaywall } from "../src/pipeline/fulltext.js";
import { channelIdFromHtml } from "../src/connectors/youtube.js";
import { fixture } from "./helpers.js";

describe("YouTube URLs", () => {
  it.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10", { kind: "video", id: "dQw4w9WgXcQ" }],
    ["https://youtu.be/dQw4w9WgXcQ", { kind: "video", id: "dQw4w9WgXcQ" }],
    ["https://youtube.com/shorts/dQw4w9WgXcQ", { kind: "video", id: "dQw4w9WgXcQ" }],
    ["https://www.youtube.com/live/dQw4w9WgXcQ", { kind: "video", id: "dQw4w9WgXcQ" }],
    ["https://www.youtube.com/embed/dQw4w9WgXcQ", { kind: "video", id: "dQw4w9WgXcQ" }],
    ["https://www.youtube.com/playlist?list=PL123", { kind: "playlist", id: "PL123" }],
    ["https://www.youtube.com/@lennyspodcast", { kind: "channel_handle", handle: "@lennyspodcast" }],
    ["https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv", { kind: "channel_id", id: "UCabcdefghijklmnopqrstuv" }],
    ["https://www.youtube.com/c/ProductSchool", { kind: "channel_custom", path: "/c/ProductSchool" }],
    ["youtube.com/@x/videos", { kind: "channel_handle", handle: "@x" }],
  ])("%s", (url, exp) => expect(parseYouTube(url)).toEqual(exp));
  it("rejects other hosts", () => expect(parseYouTube("https://vimeo.com/123")).toBeUndefined());
  it("finds channel id in page html", () => expect(channelIdFromHtml('..."externalId":"UCabcdefghijklmnopqrstuv"...')).toBe("UCabcdefghijklmnopqrstuv"));
});

describe("feeds", () => {
  it("parses YouTube Atom", () => {
    const f = parseFeed(fixture("yt-channel-feed.xml"));
    expect(f.title).toBe("Product Talks");
    expect(f.entries[0]).toMatchObject({ videoId: "AAAAAAAAAAA", title: "Opportunity solution trees in practice" });
  });
  it("parses RSS with content:encoded", () => {
    const f = parseFeed(fixture("substack-feed.xml"));
    expect(f.generator).toBe("Substack");
    expect(f.entries[0].contentHtml).toContain("Most teams treat the roadmap");
    expect(f.entries[0].author).toBe("John Cutler");
  });
  it("parses JSON Feed", () => {
    const f = parseFeed(JSON.stringify({ version: "https://jsonfeed.org/version/1.1", title: "J", items: [{ id: "1", url: "https://a.test/1", content_html: "<p>x</p>", date_published: "2026-01-01T00:00:00Z" }] }));
    expect(f.entries[0].url).toBe("https://a.test/1");
  });
  it("rejects HTML", () => expect(() => parseFeed("<html><body>hi</body></html>")).toThrow());
  it("discovers feed links", () => {
    expect(discoverFeedLinks('<link rel="alternate" type="application/rss+xml" href="/feed.xml"><link rel="stylesheet" href="/a.css">', "https://b.test/x")).toEqual(["https://b.test/feed.xml"]);
  });
  it("maps platform URLs to feeds", () => {
    expect(knownFeedUrl("https://cutlefish.substack.com/p/x")).toBe("https://cutlefish.substack.com/feed");
    expect(knownFeedUrl("https://medium.com/@johncutlefish")).toBe("https://medium.com/feed/@johncutlefish");
    expect(knownFeedUrl("https://medium.com/tag/product-management")).toBe("https://medium.com/feed/tag/product-management");
    expect(platformOf("https://medium.com/feed/@a")).toBe("medium");
  });
  it("canonicalizes URLs", () => {
    expect(canonicalUrl("https://A.test/post/?utm_source=x&id=2#top")).toBe("https://a.test/post?id=2");
  });
});

describe("evidence rule", () => {
  const content = "[0:00] The biggest mistake teams make is “starting with solutions” instead of the desired outcome.";
  it("drops invented evidence", () => {
    const x: any = { core_insight: "a", core_action: "b", summary: "", hypotheses: [], processes: [], claims: [], quotes: [], relations: [], topics: [], entities: [],
      insights: [
        { text: "ok", evidence_quote: "The biggest mistake teams make is \"starting with solutions\"", timestamp_s: 0, actionability: 4 },
        { text: "bad", evidence_quote: "teams should always ship weekly no matter what", timestamp_s: null, actionability: 4 }] };
    const { result, dropped } = applyEvidenceRule(x, content);
    expect(result.insights.map(i => i.text)).toEqual(["ok"]);
    expect(dropped).toHaveLength(1);
  });
});

describe("chunking and transcripts", () => {
  it("chunks long text with overlap at paragraph cuts", () => {
    const text = Array.from({ length: 300 }, (_, i) => `Paragraph ${i} ` + "x".repeat(500)).join("\n\n");
    const parts = chunk(text, 20_000, 500);
    expect(parts.length).toBeGreaterThan(7);
    expect(parts.every(p => p.length <= 20_000)).toBe(true);
    expect(parts[1].startsWith(parts[0].slice(-500))).toBe(true);
  });
  it("short text is one chunk", () => expect(chunk("abc")).toEqual(["abc"]));
  it("json3 to markdown paragraphs with timestamps", () => {
    const segs = parseJson3(fixture("yt-json3.json"));
    expect(segs).toHaveLength(4);
    const md = segmentsToMarkdown(segs);
    expect(md.split("\n\n")).toHaveLength(2);
    expect(md).toContain("[1:10] interview one customer");
    expect(fmt(3725)).toBe("1:02:05");
  });
});

describe("article extraction", () => {
  it("extracts main text, detects paywall", () => {
    const body = "<p>" + "Real article sentence about product strategy. ".repeat(30) + "</p>";
    const html = `<html><head><title>T</title><meta property="article:published_time" content="2026-12-01T00:00:00Z"></head><body><nav>menu menu</nav><article><h1>Title</h1>${body}<img src="/img/a.png"></article><footer>footer</footer></body></html>`;
    const a = extractArticle(html, "https://blog.test/post");
    expect(a.markdown).toContain("Real article sentence");
    expect(a.markdown).toContain("https://blog.test/img/a.png");
    expect(a.publishedAt?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(detectPaywall('<div class="paywall-cta">')).toBe(true);
  });
});
