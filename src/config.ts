import { z } from "zod";

const Env = z.object({
  DATABASE_URL: z.string().default("postgres://app:app@localhost:5432/content"),
  PORT: z.coerce.number().default(8080),
  APP_PASSWORD: z.string().default("change-me"),
  SESSION_SECRET: z.string().default("dev-secret-change-me"),
  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_BASE_URL: z.string().default("https://openrouter.ai/api/v1"),
  EXTRACTION_MODEL: z.string().default("deepseek/deepseek-v4-flash"),
  YOUTUBE_API_KEY: z.string().optional(),
  YTDLP_PATH: z.string().default("yt-dlp"),
  ASSETS_DIR: z.string().default("./data/assets"),
  MONTHLY_BUDGET_EUR: z.coerce.number().default(100),
  EUR_PER_USD: z.coerce.number().default(0.92),
  WORKER_CONCURRENCY: z.coerce.number().default(3),
  RUN_WORKER: z.enum(["true", "false"]).default("true"),
  USER_AGENT: z.string().default("content-extractor/0.1 (internal research tool)"),
});

export type Config = z.infer<typeof Env>;
export const config: Config = Env.parse(process.env);
