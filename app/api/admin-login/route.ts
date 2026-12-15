import { env } from "cloudflare:workers";
import { z } from "zod";
import { appOrigin } from "@/lib/identity";
import { adminAccessConfigured, adminAccessCookie, verifyAdminPassword } from "@/lib/admin-access";
import { ApiError, body, fail, limit, one } from "@/lib/server";
import { cookieValue, digest, privateHeaders, randomToken } from "@/lib/security";

export const dynamic = "force-dynamic";

const credentials = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(12).max(256),
});

export async function POST(req: Request) {
  try {
    const origin = appOrigin();
    if (!origin || req.headers.get("origin") !== origin)
      throw new ApiError("İstek kaynağı geçersiz.", 403);
    await limit(req, "owner-password-login", 6);
    // Also enforce a shared budget, independently of client-supplied IP headers.
    await limit(new Request(req.url), "owner-password-login-global", 20);
    const input = credentials.parse(await body(req));
    const config = env as any;
    const owner = String(config.PLATFORM_OWNER_EMAIL || "").trim().toLowerCase();
    const ids = String(config.PLATFORM_ADMIN_USER_IDS || "").split(",").map(v => v.trim()).filter(Boolean);
    if (!owner || !ids.length || !env.DB || !adminAccessConfigured())
      throw new ApiError("Yönetici girişi henüz yapılandırılmadı.", 503);
    const validPassword = await verifyAdminPassword(input.password);
    const rows = await env.DB.prepare("SELECT user_id,email FROM admins WHERE lower(email)=?")
      .bind(owner).all<{user_id:string;email:string}>();
    const matches = rows.results.filter(row => ids.includes(row.user_id));
    const actor = matches.length === 1 ? matches[0] : null;
    if (!validPassword || input.email.toLowerCase() !== owner || !actor)
      throw new ApiError("E-posta veya şifre yanlış.", 401);
    const profile = await one("SELECT name,disabled FROM profiles WHERE user_id=?", actor.user_id);
    if (profile?.disabled)
      throw new ApiError("E-posta veya şifre yanlış.", 401);

    const token = randomToken(), stamp = Date.now(), seconds = 8 * 3600;
    const adminCookie = await adminAccessCookie(actor.user_id);
    const old = cookieValue(req.headers.get("cookie"), "__Host-neta-session");
    const ops = [
      env.DB.prepare("DELETE FROM auth_sessions WHERE expires_at<=?").bind(stamp),
      env.DB.prepare("INSERT INTO auth_sessions(token_hash,user_id,email,full_name,created_at,expires_at) VALUES(?,?,?,?,?,?)")
        .bind(await digest(token), actor.user_id, actor.email, profile?.name || "", stamp, stamp + seconds * 1000),
    ];
    if (old && /^[a-f0-9]{64}$/.test(old))
      ops.push(env.DB.prepare("DELETE FROM auth_sessions WHERE token_hash=?").bind(await digest(old)));
    await env.DB.batch(ops);
    const headers = new Headers({...privateHeaders, "Content-Type":"application/json"});
    headers.append("Set-Cookie", "__Host-neta-session=" + token + "; Path=/; HttpOnly; Secure; SameSite=Lax; Priority=High; Max-Age=" + seconds);
    headers.append("Set-Cookie", adminCookie);
    return new Response(JSON.stringify({ok:true}), {status:200,headers});
  } catch (error) {
    return fail(error);
  }
}
