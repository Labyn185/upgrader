import crypto from "node:crypto";

export const STEAM_OPENID = "https://steamcommunity.com/openid/login";
const DEFAULT_SUPABASE_URL = "https://evwfemhqhvgstiskmnxi.supabase.co";

export function textResponse(status, body, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers
    }
  });
}

export function jsonResponse(status, data, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers
    }
  });
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function cookieValue(req, name) {
  const raw = req.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return "";
}

export function getSiteUrl(req) {
  try {
    const reqUrl = new URL(req.url);
    if (reqUrl.protocol === "https:") return reqUrl.origin.replace(/\/$/, "");
  } catch {}
  return (process.env.PUBLIC_SITE_URL || process.env.URL || "").replace(/\/$/, "");
}

export function getSupabaseEnv() {
  const supabaseUrl = (process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/$/, "");
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").replace(/\s+/g, "");
  const adminPassword = process.env.ADMIN_PASSWORD || "";
  return { supabaseUrl, serviceRoleKey, adminPassword };
}

export function authConfig(req) {
  const siteUrl = getSiteUrl(req);
  const { supabaseUrl, serviceRoleKey } = getSupabaseEnv();
  const missing = [];
  if (!siteUrl) missing.push("PUBLIC_SITE_URL");
  if (!supabaseUrl) missing.push("SUPABASE_URL");
  if (!serviceRoleKey) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (missing.length) {
    return {
      ok: false,
      response: textResponse(
        503,
        "Steam-вхід не налаштовано. У Netlify → Site configuration → Environment variables додай змінні: " +
          missing.join(", ") +
          ", і зроби redeploy."
      )
    };
  }
  try {
    const site = new URL(siteUrl);
    const supa = new URL(supabaseUrl);
    if (site.protocol !== "https:" || supa.protocol !== "https:") throw new Error("HTTPS required");
  } catch {
    return { ok: false, response: textResponse(503, "Некоректні URL у налаштуваннях авторизації.") };
  }
  return { ok: true, siteUrl, supabaseUrl, serviceRoleKey };
}

export function signOAuthState(state, telegram, secret) {
  const payload = Buffer.from(
    JSON.stringify({ s: state, t: telegram, exp: Date.now() + 10 * 60 * 1000 }),
    "utf8"
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyOAuthState(cookieToken, expectedState, secret) {
  if (!cookieToken || !expectedState) return null;
  const parts = String(cookieToken).split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  if (!safeEqual(sig, expectedSig)) return null;
  let data;
  try {
    data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!data || typeof data.s !== "string" || typeof data.t !== "string") return null;
  if (!Number.isFinite(data.exp) || Date.now() > data.exp) return null;
  if (!safeEqual(data.s, expectedState)) return null;
  return data.t;
}

export async function adminRequest(supabaseUrl, serviceRoleKey, endpoint, options = {}) {
  const authHeaders = serviceRoleKey.startsWith("sb_secret_")
    ? { apikey: serviceRoleKey }
    : { apikey: serviceRoleKey, authorization: "Bearer " + serviceRoleKey };
  const response = await fetch(supabaseUrl + endpoint, {
    ...options,
    headers: {
      ...authHeaders,
      "content-type": "application/json",
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.msg || data.message || data.error_description || "Supabase admin request failed");
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function findOrCreateSteamUser(supabaseUrl, serviceRoleKey, steamId, telegramUsername) {
  const email = "steam-" + steamId + "@users.labincoins.invalid";
  let user;
  try {
    user = await adminRequest(supabaseUrl, serviceRoleKey, "/auth/v1/admin/users", {
      method: "POST",
      body: JSON.stringify({
        email,
        email_confirm: true,
        user_metadata: { provider: "steam", steam_id: steamId, telegram_username: telegramUsername }
      })
    });
  } catch (error) {
    if (error.status !== 422 && error.status !== 400) throw error;
    let page = 1;
    while (page <= 20 && !user) {
      const result = await adminRequest(
        supabaseUrl,
        serviceRoleKey,
        "/auth/v1/admin/users?page=" + page + "&per_page=100"
      );
      user = (result.users || []).find((item) => item.email === email);
      if ((result.users || []).length < 100) break;
      page++;
    }
    if (!user) throw error;
    user = await adminRequest(
      supabaseUrl,
      serviceRoleKey,
      "/auth/v1/admin/users/" + encodeURIComponent(user.id),
      {
        method: "PUT",
        body: JSON.stringify({
          user_metadata: { ...(user.user_metadata || {}), provider: "steam", steam_id: steamId, telegram_username: telegramUsername }
        })
      }
    );
  }
  if (user.app_metadata?.role === "admin") {
    const { role, ...remainingMetadata } = user.app_metadata;
    user = await adminRequest(
      supabaseUrl,
      serviceRoleKey,
      "/auth/v1/admin/users/" + encodeURIComponent(user.id),
      {
        method: "PUT",
        body: JSON.stringify({ app_metadata: remainingMetadata })
      }
    );
  }
  return { user, email };
}

export async function createSupabaseLoginLink(supabaseUrl, serviceRoleKey, siteUrl, email) {
  return adminRequest(supabaseUrl, serviceRoleKey, "/auth/v1/admin/generate_link", {
    method: "POST",
    body: JSON.stringify({ type: "magiclink", email, redirect_to: siteUrl + "/" })
  });
}
