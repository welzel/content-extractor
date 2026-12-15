import type { Ctx } from "../ctx.js";

export interface ChatMessage { role: "system" | "user" | "assistant"; content: string }
export interface LlmResult { content: string; model: string; tokensIn: number; tokensOut: number; costUsd: number }

export class BudgetExceeded extends Error { constructor(public spentEur: number, public budgetEur: number) { super(`Monthly budget reached: ${spentEur.toFixed(2)} of ${budgetEur} EUR`); } }

/** Spend this calendar month (EUR), from the usage ledger. */
export async function monthSpendEur(ctx: Ctx): Promise<number> {
  const r = await ctx.db.one<{ usd: string }>("SELECT coalesce(sum(cost_usd),0) AS usd FROM usage_ledger WHERE at >= date_trunc('month', now())");
  return Number(r?.usd ?? 0) * ctx.config.EUR_PER_USD;
}

export async function budgetEur(ctx: Ctx): Promise<number> {
  const r = await ctx.db.one<{ value: number }>("SELECT value FROM settings WHERE key='monthly_budget_eur'");
  return Number(r?.value ?? ctx.config.MONTHLY_BUDGET_EUR);
}

export async function assertBudget(ctx: Ctx) {
  const [spent, budget] = [await monthSpendEur(ctx), await budgetEur(ctx)];
  if (spent >= budget) throw new BudgetExceeded(spent, budget);
}

/** One chat completion via OpenRouter, JSON schema output optional. Records cost in the ledger. */
export async function chat(ctx: Ctx, opts: {
  model?: string; messages: ChatMessage[]; schema?: { name: string; schema: object }; purpose: string; ref?: string; maxTokens?: number;
}): Promise<LlmResult> {
  if (!ctx.config.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY is not set");
  await assertBudget(ctx);
  const setting = await ctx.db.one<{ value: string }>("SELECT value FROM settings WHERE key='extraction_model'");
  const model = opts.model ?? setting?.value ?? ctx.config.EXTRACTION_MODEL;
  const body: any = {
    model, messages: opts.messages, temperature: 0.2, max_tokens: opts.maxTokens ?? 8000,
    usage: { include: true },
    provider: { require_parameters: !!opts.schema },
  };
  if (opts.schema) body.response_format = { type: "json_schema", json_schema: { name: opts.schema.name, strict: true, schema: opts.schema.schema } };
  const res = await ctx.fetch(`${ctx.config.OPENROUTER_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${ctx.config.OPENROUTER_API_KEY}`, "content-type": "application/json", "x-title": "content-extractor" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(300_000),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(`OpenRouter ${res.status}: ${JSON.stringify(j.error ?? j).slice(0, 500)}`);
  const u = j.usage ?? {};
  const out: LlmResult = {
    content: j.choices?.[0]?.message?.content ?? "", model: j.model ?? model,
    tokensIn: u.prompt_tokens ?? 0, tokensOut: u.completion_tokens ?? 0, costUsd: Number(u.cost ?? 0),
  };
  await ctx.db.query(
    "INSERT INTO usage_ledger(service, model, purpose, tokens_in, tokens_out, cost_usd, ref) VALUES ('openrouter',$1,$2,$3,$4,$5,$6)",
    [out.model, opts.purpose, out.tokensIn, out.tokensOut, out.costUsd, opts.ref ?? null]);
  return out;
}
