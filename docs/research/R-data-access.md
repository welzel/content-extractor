# Research: data access per source (R-1, R-2 partial, R-10 partial)

Date: 2026-12-15 | Desk research, not yet measured live.

## Key finding
v1 runs on the user's Mac. Requests leave from a home (residential) IP. YouTube blocks mainly datacenter IPs, so unofficial transcript access works locally without proxies. A cloud deployment later needs a residential proxy or a paid transcript API.

## Per source

| Source | Method | Key needed | Cost | Notes |
|---|---|---|---|---|
| YouTube: new uploads | channel RSS `youtube.com/feeds/videos.xml?channel_id=` | no | free | last ~15 videos |
| YouTube: channel / playlist listing, handle resolution | `yt-dlp --flat-playlist -J` | no | free | no quota; Data API v3 optional fallback |
| YouTube: metadata | `yt-dlp -J` or Data API v3 | optional | free (Data API quota 10k units/day) | |
| YouTube: transcript | provider chain: 1) `yt-dlp` auto-subs (json3), 2) `youtubei.js`, 3) optional paid API | no (3: yes) | free; paid ~$0.6 per 1k | 2026: datacenter IPs blocked; some clients need a PO token, `yt-dlp` tracks these changes fastest |
| Blog / RSS, Substack, Medium | RSS / Atom, then full-text extraction (Readability) | no | free | Substack `/feed`, Medium `medium.com/feed/@user` |
| Hacker News (stage 3) | official Firebase API + Algolia search API | no | free | |
| Podcasts (stage 3) | RSS + `podcast:transcript` tag; Podcast Index API for lookup | Podcast Index: free key | free | roughly a quarter of top shows publish transcripts; Taddy free tier as alternative |
| Web pages (stage 3) | fetch + Readability | no | free | |
| Person discovery (stage 2) | OpenRouter `openrouter:web_search` (Exa) | OpenRouter | $0.005 per search (up to 10 results) | Exa strongest on people search |
| LLM extraction | OpenRouter, JSON schema output | OpenRouter | see cost model | |

## Hosts to allow (only needed for live tests inside Claude's cloud workspace; the app on the Mac needs no allowlist)
`youtube.com`, `www.youtube.com`, `youtubei.googleapis.com`, `www.googleapis.com`, `openrouter.ai`, `hacker-news.firebaseio.com`, `hn.algolia.com`, `substack.com`, `medium.com`, `api.podcastindex.org`. Blogs live on arbitrary domains: "all domains" is simpler.

## Cost model (R-6, first estimate)
- Typical item: 8k input tokens (30 min video or long article), 1.5k output tokens.
- Default extraction model: a low-cost model with reliable JSON schema output (e.g. DeepSeek V4 Flash class, ~$0.14 / $0.28 per 1M tokens): ~$0.0015 per item.
- 100k items: ~$150 one-off. Ongoing (est. 3k new items / month): ~$5 / month.
- Budget 100 EUR / month: enforced in the app (stops LLM jobs when reached).
- Quality first: R-16 compares default model vs a frontier model on the 50 test items before backfills.
