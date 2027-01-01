import crypto from "node:crypto";
import { STEAM_OPENID, authConfig, authErrorPage, signOAuthState } from "./_auth.mjs";

export default async function (req) {
  try {
    const cfg = authConfig(req);
    if (!cfg.ok) return cfg.response;

    const rawBody = await req.text();
    const payload = Object.fromEntries(new URLSearchParams(rawBody));
    const telegram = String(payload.telegram_username || "").trim().replace(/^@/, "");
    if (!/^[A-Za-z0-9_]{5,32}$/.test(telegram)) {
      return authErrorPage(400, "Вкажи Telegram username: 5–32 символи, латинські літери, цифри або _.");
    }

    const state = crypto.randomBytes(24).toString("hex");
    const signedCookie = signOAuthState(state, telegram, cfg.serviceRoleKey);

    const callback = new URL("/auth/steam/callback", cfg.siteUrl);
    callback.searchParams.set("state", state);
    const realm = new URL("/", cfg.siteUrl).toString();
    const steam = new URL(STEAM_OPENID);
    steam.searchParams.set("openid.ns", "http://specs.openid.net/auth/2.0");
    steam.searchParams.set("openid.mode", "checkid_setup");
    steam.searchParams.set("openid.return_to", callback.toString());
    steam.searchParams.set("openid.realm", realm);
    steam.searchParams.set("openid.identity", "http://specs.openid.net/auth/2.0/identifier_select");
    steam.searchParams.set("openid.claimed_id", "http://specs.openid.net/auth/2.0/identifier_select");

    return new Response(null, {
      status: 303,
      headers: {
        location: steam.toString(),
        "set-cookie": `steam_oauth_state=${signedCookie}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`,
        "cache-control": "no-store"
      }
    });
  } catch (error) {
    console.error("Steam start failed:", error);
    return authErrorPage(500, "Внутрішня помилка сервера.");
  }
}

export const config = {
  path: "/auth/steam/start",
  method: "POST"
};
