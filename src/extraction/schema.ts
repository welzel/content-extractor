import { z } from "zod";

/** Extraction output (jobs doc S5). Zod for validation, JSON schema (strict) for the LLM. */
export const Extraction = z.object({
  core_insight: z.string().min(1),
  core_action: z.string().min(1),
  summary: z.string(),
  insights: z.array(z.object({ text: z.string(), evidence_quote: z.string(), timestamp_s: z.number().nullable(), actionability: z.number().int().min(1).max(5) })),
  hypotheses: z.array(z.object({ statement: z.string(), evidence_quote: z.string(), how_to_test: z.string() })),
  processes: z.array(z.object({ name: z.string(), steps: z.array(z.string()), when_to_use: z.string(), evidence_quote: z.string() })),
  claims: z.array(z.object({ text: z.string(), type: z.enum(["fact", "opinion", "prediction"]), evidence_quote: z.string() })),
  quotes: z.array(z.object({ text: z.string(), speaker: z.string().nullable(), timestamp_s: z.number().nullable() })),
  entities: z.array(z.object({
    name: z.string(), type: z.enum(["person", "org", "event", "product"]), subtype: z.string().nullable(),
    role: z.enum(["author", "host", "guest", "speaker", "mentioned"]), evidence_quote: z.string(),
  })),
  relations: z.array(z.object({ subject: z.string(), predicate: z.string(), object: z.string(), evidence_quote: z.string(), confidence: z.number().min(0).max(1) })),
  topics: z.array(z.object({ label: z.string(), weight: z.number().min(0).max(1) })),
});
export type ExtractionT = z.infer<typeof Extraction>;

const str = { type: "string" };
const num = { type: "number" };
const nstr = { type: ["string", "null"] };
const nnum = { type: ["number", "null"] };
const obj = (props: Record<string, object>) => ({ type: "object", additionalProperties: false, required: Object.keys(props), properties: props });
const arr = (items: object) => ({ type: "array", items });

export const extractionJsonSchema = obj({
  core_insight: str,
  core_action: str,
  summary: str,
  insights: arr(obj({ text: str, evidence_quote: str, timestamp_s: nnum, actionability: { type: "integer", minimum: 1, maximum: 5 } })),
  hypotheses: arr(obj({ statement: str, evidence_quote: str, how_to_test: str })),
  processes: arr(obj({ name: str, steps: arr(str), when_to_use: str, evidence_quote: str })),
  claims: arr(obj({ text: str, type: { type: "string", enum: ["fact", "opinion", "prediction"] }, evidence_quote: str })),
  quotes: arr(obj({ text: str, speaker: nstr, timestamp_s: nnum })),
  entities: arr(obj({ name: str, type: { type: "string", enum: ["person", "org", "event", "product"] }, subtype: nstr,
    role: { type: "string", enum: ["author", "host", "guest", "speaker", "mentioned"] }, evidence_quote: str })),
  relations: arr(obj({ subject: str, predicate: str, object: str, evidence_quote: str, confidence: num })),
  topics: arr(obj({ label: str, weight: num })),
});

export const PROMPT_VERSION = "extract-v1";

export const SYSTEM_PROMPT = `You condense research content into actionable output for product and strategy work.

Rules:
- core_insight: the single most important, non-obvious insight, one sentence.
- core_action: one concrete action a product leader could take this week based on it, imperative, one sentence.
- summary: at most 5 sentences.
- insights: up to 8, each actionable or decision-relevant, rated 1-5 for actionability (5 = can act directly).
- hypotheses: testable statements the content proposes or implies, with how to test them.
- processes: frameworks, methods or step-by-step practices described in the content.
- claims: important factual claims, opinions and predictions.
- quotes: up to 5 strong verbatim quotes with speaker if known.
- entities: people, organizations (company, publication, podcast, community), events (conference, meetup, webinar) and products named in the content, with their role in this item.
- relations: facts linking two entities, predicate one of: works_at, founded, advises, invests_in, spoke_at, organized_by, cites, recommends, part_of.
- topics: 3-8 short topic labels (lowercase, 1-3 words, e.g. "product discovery", "pricing"), weight = share of the content.
- EVERY evidence_quote must be copied verbatim from the content (a short span, 5-30 words). Never paraphrase in evidence_quote. If you cannot quote evidence, leave the record out.
- For transcripts, timestamp_s is the start second of the evidence (from the [mm:ss] markers), else null.
- Write in English. Do not invent facts not in the content.`;

export const REDUCE_PROMPT = `You receive partial extractions from consecutive chunks of ONE long item.
Merge them into one extraction: pick the single best core_insight and core_action for the whole item, write one summary (max 5 sentences),
deduplicate insights, hypotheses, processes, claims, quotes, entities, relations; keep the strongest; renormalize topic weights to the whole item.
Keep evidence_quote values exactly as given (they are verbatim from the content).`;
