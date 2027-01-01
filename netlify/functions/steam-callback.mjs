import {
  STEAM_OPENID,
  authConfig,
  authErrorPage,
  cookieValue,
  createSupabaseLoginLink,
  findOrCreateSteamUser,
  verifyOAuthState
} from "./_auth.mjs";

export default async function (req) {
  const clearCookie = "steam_oauth_state=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0";
  try {
    const cfg = authConfig(req);
    if (!cfg.ok) return cfg.response;

    const url = new URL(req.url);
    const state = url.searchParams.get("state") || "";
    const savedToken = cookieValue(req, "steam_oauth_state");
    const telegram = verifyOAuthState(savedToken, state, cfg.serviceRoleKey);
    if (!telegram) {
      return authErrorPage(400, "Помилка перевірки запиту або сесія входу застаріла. Повернись на сайт і повтори вхід.", {
        "set-cookie": clearCookie
      });
    }

    const params = Object.fromEntries([...url.searchParams.entries()].filter(([key]) => key.startsWith("openid.")));
    const claimed = params["openid.claimed_id"] || "";
    const identity = params["openid.identity"] || "";
    const expectedReturn = new URL("/auth/steam/callback", cfg.siteUrl);
    expectedReturn.searchParams.set("state", state);

    if (params["openid.return_to"] !== expectedReturn.toString()) {
      return authErrorPage(400, "Steam повернув некоректну адресу авторизації.", { "set-cookie": clearCookie });
    }
    if (params["openid.op_endpoint"] !== STEAM_OPENID) {
      return authErrorPage(400, "Невідомий OpenID-сервер.", { "set-cookie": clearCookie });
    }
    const match = /^https?:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/.exec(claimed);
    if (!match || identity !== claimed) {
      return authErrorPage(400, "Не вдалося визначити SteamID.", { "set-cookie": clearCookie });
    }
    const signed = new Set(String(params["openid.signed"] || "").split(","));
    for (const required of ["claimed_id", "identity", "return_to", "response_nonce", "op_endpoint"]) {
      if (!signed.has(required)) {
        return authErrorPage(400, "Steam-відповідь не пройшла перевірку підпису.", { "set-cookie": clearCookie });
      }
    }
    const nonce = params["openid.response_nonce"] || "";
    const nonceTime = Date.parse(nonce.slice(0, 20));
    if (!nonce || !Number.isFinite(nonceTime) || Math.abs(Date.now() - nonceTime) > 10 * 60 * 1000) {
      return authErrorPage(400, "Steam-відповідь застаріла. Повтори вхід.", { "set-cookie": clearCookie });
    }

    const verify = new URLSearchParams();
    for (const [key, value] of url.searchParams.entries()) {
      if (key.startsWith("openid.")) verify.set(key, value);
    }
    verify.set("openid.mode", "check_authentication");
    const verifiedResponse = await fetch(STEAM_OPENID, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: verify.toString()
    });
    const verifiedText = await verifiedResponse.text();
    if (!verifiedResponse.ok || !/^is_valid:true\s*$/m.test(verifiedText)) {
      return authErrorPage(401, "Steam не підтвердив авторизацію. Спробуй ще раз.", { "set-cookie": clearCookie });
    }

    if (!/^[A-Za-z0-9_]{5,32}$/.test(telegram)) {
      return authErrorPage(400, "Telegram username не пройшов перевірку.", { "set-cookie": clearCookie });
    }

    const steamId = match[1];
    const { email } = await findOrCreateSteamUser(cfg.supabaseUrl, cfg.serviceRoleKey, steamId, telegram);
    const link = await createSupabaseLoginLink(cfg.supabaseUrl, cfg.serviceRoleKey, cfg.siteUrl, email);
    const tokenHash = link.hashed_token || link.properties?.hashed_token;
    if (!tokenHash) throw new Error("Supabase не повернув одноразовий токен входу.");

    return new Response(null, {
      status: 303,
      headers: {
        location: cfg.siteUrl + "/#steam_login=1&token_hash=" + encodeURIComponent(tokenHash),
        "set-cookie": clearCookie,
        "cache-control": "no-store"
      }
    });
  } catch (error) {
    console.error("Steam callback failed:", error);
    return authErrorPage(500, "Внутрішня помилка сервера.", { "set-cookie": clearCookie });
  }
}

export const config = {
  path: "/auth/steam/callback",
  method: "GET"
};
