import { createHmac, timingSafeEqual } from "node:crypto";
import type { Context, Next } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Ctx } from "../ctx.js";

/**
 * v1 auth (ADR-001): one shared password for the team, plus name + email for attribution.
 * Session = signed cookie "uid.expiry.sig".
 */
const COOKIE = "ce_session";
const sign = (secret: string, v: string) => createHmac("sha256", secret).update(v).digest("base64url");

export function issue(ctx: Ctx, c: Context, userId: number) {
  const exp = Date.now() + 30 * 864e5;
  const v = `${userId}.${exp}`;
  setCookie(c, COOKIE, `${v}.${sign(ctx.config.SESSION_SECRET, v)}`, { httpOnly: true, sameSite: "Lax", path: "/", maxAge: 30 * 86400 });
}

export function readSession(ctx: Ctx, c: Context): number | undefined {
  const raw = getCookie(c, COOKIE);
  if (!raw) return;
  const [uid, exp, sig] = raw.split(".");
  const expect = sign(ctx.config.SESSION_SECRET, `${uid}.${exp}`);
  if (!sig || sig.length !== expect.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return;
  if (Number(exp) < Date.now()) return;
  return Number(uid);
}

export const logout = (c: Context) => deleteCookie(c, COOKIE, { path: "/" });

export function passwordOk(ctx: Ctx, pw: string) {
  const a = Buffer.from(sign("pw", pw)), b = Buffer.from(sign("pw", ctx.config.APP_PASSWORD));
  return timingSafeEqual(a, b);
}

export type Env = { Variables: { user: { id: number; role: "admin" | "member"; name: string; email: string } } };

export const requireUser = (ctx: Ctx) => async (c: Context<Env>, next: Next) => {
  const uid = readSession(ctx, c);
  const user = uid ? await ctx.db.one("SELECT id, role, name, email FROM users WHERE id=$1", [uid]) : undefined;
  if (!user) return c.json({ error: "unauthorized" }, 401);
  c.set("user", user);
  await next();
};

export const requireAdmin = async (c: Context<Env>, next: Next) => {
  if (c.get("user").role !== "admin") return c.json({ error: "admin only" }, 403);
  await next();
};
