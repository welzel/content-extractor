import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
td.remove(["script", "style", "noscript", "iframe", "form", "button"] as any);
// drop tracking pixels and tiny images
td.addRule("pixels", {
  filter: (n: any) => n.nodeName === "IMG" && (/^(1|0)$/.test(n.getAttribute("width") ?? "") || /pixel|track|beacon/i.test(n.getAttribute("src") ?? "")),
  replacement: () => "",
});

export function htmlToMarkdown(html: string, baseUrl?: string): string {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  if (baseUrl) absolutize(document, baseUrl);
  return cleanMd(td.turndown(document.body as any));
}

export interface Extracted { title?: string; byline?: string; markdown: string; textLength: number; paywalled: boolean; publishedAt?: Date }

/** Full-text extraction from an article page (Mozilla Readability). */
export function extractArticle(html: string, url: string): Extracted {
  const { document } = parseHTML(html);
  absolutize(document, url);
  const paywalled = detectPaywall(html);
  const publishedAt = metaDate(document);
  const art = new Readability(document as any, { charThreshold: 300 }).parse();
  if (!art?.content) return { markdown: "", textLength: 0, paywalled, publishedAt };
  const markdown = htmlToMarkdown(art.content);
  return { title: art.title ?? undefined, byline: art.byline ?? undefined, markdown, textLength: (art.textContent ?? "").trim().length, paywalled, publishedAt };
}

export function detectPaywall(html: string): boolean {
  return /"audience":"only_paid"|class="[^"]*paywall[^"]*"|Member-only story|This post is for paid subscribers|subscribe to continue reading/i.test(html);
}

function metaDate(document: any): Date | undefined {
  const v = document.querySelector('meta[property="article:published_time"]')?.getAttribute("content")
    ?? document.querySelector('meta[name="date"]')?.getAttribute("content")
    ?? document.querySelector("time[datetime]")?.getAttribute("datetime");
  const d = v ? new Date(v) : undefined;
  return d && !isNaN(+d) ? d : undefined;
}

function absolutize(document: any, base: string) {
  for (const [sel, attr] of [["a[href]", "href"], ["img[src]", "src"]] as const) {
    for (const el of document.querySelectorAll(sel)) {
      try { el.setAttribute(attr, new URL(el.getAttribute(attr), base).toString()); } catch { /* ignore */ }
    }
  }
}

const cleanMd = (md: string) => md.replace(/\n{3,}/g, "\n\n").replace(/[ \t]+\n/g, "\n").trim();

export const textLength = (md: string) => md.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/[#*_>`\-\[\]()]/g, "").replace(/\s+/g, " ").trim().length;
