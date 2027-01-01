import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 10000);
const SITE_URL = (process.env.PUBLIC_SITE_URL || "").replace(/\/$/, "");
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SUPABASE_SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").replace(/\s+/g, "");
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const STEAM_OPENID = "https://steamcommunity.com/openid/login";
const nonceCache = new Map();
const loginStates = new Map();
const types = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
  ".woff": "font/woff", ".woff2": "font/woff2"
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers });
  res.end(body);
}
function cookieValue(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return "";
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function authConfig(res) {
  const missing = [];
  if (!SITE_URL) missing.push("PUBLIC_SITE_URL");
  if (!SUPABASE_URL) missing.push("SUPABASE_URL");
  if (!SUPABASE_SERVICE_ROLE_KEY) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (missing.length) {
    send(res, 503, "Steam-вхід не налаштовано. У Render → Environment додай змінні: " + missing.join(", ") + ". Збережи зміни та дочекайся перезапуску сервісу.");
    return false;
  }
  try {
    const site = new URL(SITE_URL);
    const supa = new URL(SUPABASE_URL);
    if (site.protocol !== "https:" || supa.protocol !== "https:") throw new Error("HTTPS required");
  } catch {
    send(res, 503, "Некоректні URL у налаштуваннях авторизації.");
    return false;
  }
  return true;
}
async function readBody(req, limit = 4096) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new Error("Request too large");
  }
  return body;
}
async function adminRequest(endpoint, options = {}) {
  const authHeaders = SUPABASE_SERVICE_ROLE_KEY.startsWith("sb_secret_")
    ? { apikey: SUPABASE_SERVICE_ROLE_KEY }
    : { apikey: SUPABASE_SERVICE_ROLE_KEY, authorization: "Bearer " + SUPABASE_SERVICE_ROLE_KEY };
  const response = await fetch(SUPABASE_URL + endpoint, {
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
async function findOrCreateSteamUser(steamId, telegramUsername) {
  const email = "steam-" + steamId + "@users.labincoins.invalid";
  let user;
  try {
    user = await adminRequest("/auth/v1/admin/users", {
      method: "POST",
      body: JSON.stringify({
        email, email_confirm: true,
        user_metadata: { provider: "steam", steam_id: steamId, telegram_username: telegramUsername }
      })
    });
  } catch (error) {
    if (error.status !== 422 && error.status !== 400) throw error;
    let page = 1;
    while (page <= 20 && !user) {
      const result = await adminRequest("/auth/v1/admin/users?page=" + page + "&per_page=100");
      user = (result.users || []).find(item => item.email === email);
      if ((result.users || []).length < 100) break;
      page++;
    }
    if (!user) throw error;
    user = await adminRequest("/auth/v1/admin/users/" + encodeURIComponent(user.id), {
      method: "PUT",
      body: JSON.stringify({
        user_metadata: { ...(user.user_metadata || {}), provider: "steam", steam_id: steamId, telegram_username: telegramUsername }
      })
    });
  }
  if (user.app_metadata?.role === "admin") {
    const { role, ...remainingMetadata } = user.app_metadata;
    user = await adminRequest("/auth/v1/admin/users/" + encodeURIComponent(user.id), {
      method: "PUT",
      body: JSON.stringify({ app_metadata: remainingMetadata })
    });
  }
  return { user, email };
}
async function createSupabaseLoginLink(email) {
  return adminRequest("/auth/v1/admin/generate_link", {
    method: "POST",
    body: JSON.stringify({ type: "magiclink", email, redirect_to: SITE_URL + "/" })
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://localhost");
    const pathname = url.pathname;

    if (pathname === "/favicon.ico") return send(res, 204, "");

    if (pathname === "/health") {
      return send(res, 200, JSON.stringify({ ok: true, service: "labincoins", adminPasswordConfigured: Boolean(ADMIN_PASSWORD) }), { "content-type": "application/json; charset=utf-8" });
    }


    if (pathname === "/auth/admin/unlock" && req.method === "POST") {
      if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !ADMIN_PASSWORD) {
        return send(res, 503, "Admin password is not configured on the server.");
      }
      const body = JSON.parse(await readBody(req));
      const supplied = String(body.password || "");
      const auth = String(req.headers.authorization || "");
      const accessToken = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      if (!accessToken || !safeEqual(supplied, ADMIN_PASSWORD)) {
        return send(res, 401, "Неправильний пароль адміністратора.");
      }
      const userResponse = await fetch(SUPABASE_URL + "/auth/v1/user", {
        headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, authorization: "Bearer " + accessToken }
      });
      const user = await userResponse.json().catch(() => ({}));
      if (!userResponse.ok || !user.id) return send(res, 401, "Спочатку увійди у свій акаунт.");
      await adminRequest("/auth/v1/admin/users/" + encodeURIComponent(user.id), {
        method: "PUT",
        body: JSON.stringify({ app_metadata: { ...(user.app_metadata || {}), role: "admin" } })
      });
      return send(res, 200, JSON.stringify({ ok: true }), { "content-type": "application/json; charset=utf-8" });
    }

    if (pathname === "/auth/steam/start" && req.method === "POST") {
      if (!authConfig(res)) return;
      const body = await readBody(req);
      const payload = Object.fromEntries(new URLSearchParams(body));
      const telegram = String(payload.telegram_username || "").trim().replace(/^@/, "");
      if (!/^[A-Za-z0-9_]{5,32}$/.test(telegram)) {
        return send(res, 400, "Вкажи Telegram username: 5–32 символи, латинські літери, цифри або _.");
      }
      const state = crypto.randomBytes(24).toString("hex");
      loginStates.set(state, { telegram, createdAt: Date.now() });
      for (const [key, value] of loginStates) if (Date.now() - value.createdAt > 10 * 60 * 1000) loginStates.delete(key);
      const callback = new URL("/auth/steam/callback", SITE_URL);
      callback.searchParams.set("state", state);
      const realm = new URL("/", SITE_URL).toString();
      const steam = new URL(STEAM_OPENID);
      steam.searchParams.set("openid.ns", "http://specs.openid.net/auth/2.0");
      steam.searchParams.set("openid.mode", "checkid_setup");
      steam.searchParams.set("openid.return_to", callback.toString());
      steam.searchParams.set("openid.realm", realm);
      steam.searchParams.set("openid.identity", "http://specs.openid.net/auth/2.0/identifier_select");
      steam.searchParams.set("openid.claimed_id", "http://specs.openid.net/auth/2.0/identifier_select");
      return send(res, 303, "", {
        location: steam.toString(),
        "set-cookie": "steam_oauth_state=" + state + "; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600"
      });
    }

    if (pathname === "/auth/steam/callback" && req.method === "GET") {
      if (!authConfig(res)) return;
      const state = url.searchParams.get("state") || "";
      const savedState = cookieValue(req, "steam_oauth_state");
      const clearCookie = "steam_oauth_state=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0";
      if (!state || !savedState || !safeEqual(state, savedState)) return send(res, 400, "Помилка перевірки запиту. Повернись на сайт і повтори вхід.", { "set-cookie": clearCookie });

      const loginState = loginStates.get(state);
      if (!loginState || Date.now() - loginState.createdAt > 10 * 60 * 1000) return send(res, 400, "Сесія входу застаріла. Повтори вхід.", { "set-cookie": clearCookie });
      loginStates.delete(state);
      const params = Object.fromEntries([...url.searchParams.entries()].filter(([key]) => key.startsWith("openid.")));
      const claimed = params["openid.claimed_id"] || "";
      const identity = params["openid.identity"] || "";
      const expectedReturn = new URL("/auth/steam/callback", SITE_URL);
      expectedReturn.searchParams.set("state", state);
      if (params["openid.return_to"] !== expectedReturn.toString()) return send(res, 400, "Steam повернув некоректну адресу авторизації.", { "set-cookie": clearCookie });
      if (params["openid.op_endpoint"] !== STEAM_OPENID) return send(res, 400, "Невідомий OpenID-сервер.", { "set-cookie": clearCookie });
      const match = /^https?:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/.exec(claimed);
      if (!match || identity !== claimed) return send(res, 400, "Не вдалося визначити SteamID.", { "set-cookie": clearCookie });
      const signed = new Set(String(params["openid.signed"] || "").split(","));
      for (const required of ["claimed_id", "identity", "return_to", "response_nonce", "op_endpoint"]) {
        if (!signed.has(required)) return send(res, 400, "Steam-відповідь не пройшла перевірку підпису.", { "set-cookie": clearCookie });
      }
      const nonce = params["openid.response_nonce"] || "";
      const nonceTime = Date.parse(nonce.slice(0, 20));
      if (!nonce || !Number.isFinite(nonceTime) || Math.abs(Date.now() - nonceTime) > 10 * 60 * 1000 || nonceCache.has(nonce)) {
        return send(res, 400, "Steam-відповідь застаріла або вже використана. Повтори вхід.", { "set-cookie": clearCookie });
      }
      nonceCache.set(nonce, Date.now());
      for (const [key, time] of nonceCache) if (Date.now() - time > 10 * 60 * 1000) nonceCache.delete(key);

      const verify = new URLSearchParams();
      for (const [key, value] of url.searchParams.entries()) if (key.startsWith("openid.")) verify.set(key, value);
      verify.set("openid.mode", "check_authentication");
      const verifiedResponse = await fetch(STEAM_OPENID, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: verify.toString()
      });
      const verifiedText = await verifiedResponse.text();
      if (!verifiedResponse.ok || !/^is_valid:true\s*$/m.test(verifiedText)) {
        return send(res, 401, "Steam не підтвердив авторизацію. Спробуй ще раз.", { "set-cookie": clearCookie });
      }

      const telegram = loginState.telegram;
      if (!/^[A-Za-z0-9_]{5,32}$/.test(telegram)) return send(res, 400, "Telegram username не пройшов перевірку.", { "set-cookie": clearCookie });
      const steamId = match[1];
      const { email } = await findOrCreateSteamUser(steamId, telegram);
      const link = await createSupabaseLoginLink(email);
      const tokenHash = link.hashed_token || link.properties?.hashed_token;
      if (!tokenHash) throw new Error("Supabase не повернув одноразовий токен входу.");
      return send(res, 303, "", {
        location: SITE_URL + "/#steam_login=1&token_hash=" + encodeURIComponent(tokenHash),
        "set-cookie": clearCookie
      });
    }

    let requested;
    try { requested = decodeURIComponent(pathname); }
    catch { return send(res, 400, "Bad request"); }
    const relative = requested === "/" ? "index.html" : requested.replace(/^\/+/, "");
    const filePath = path.resolve(root, relative);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) return send(res, 403, "Forbidden");
    const info = await stat(filePath);
    if (!info.isFile()) return send(res, 404, "Not found");
    const body = await readFile(filePath);
    return send(res, 200, body, {
      "content-type": types[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "cache-control": path.extname(filePath) === ".html" ? "no-cache" : "public, max-age=3600"
    });
  } catch (error) {
    console.error("Request failed:", error);
    return send(res, 500, "Внутрішня помилка сервера. Перевір журнали Render.");
  }
});

server.listen(port, "0.0.0.0", () => console.log("LABINCOINS server listening on port " + port));
