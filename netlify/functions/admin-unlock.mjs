import { adminRequest, getSupabaseEnv, jsonResponse, safeEqual, textResponse } from "./_auth.mjs";

export default async function (req) {
  try {
    const { supabaseUrl, serviceRoleKey, adminPassword } = getSupabaseEnv();
    if (!supabaseUrl || !serviceRoleKey || !adminPassword) {
      return textResponse(503, "Admin password is not configured on the server.");
    }
    const body = await req.json().catch(() => ({}));
    const supplied = String(body.password || "");
    const auth = String(req.headers.get("authorization") || "");
    const accessToken = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!accessToken || !safeEqual(supplied, adminPassword)) {
      return textResponse(401, "Неправильний пароль адміністратора.");
    }
    const userResponse = await fetch(supabaseUrl + "/auth/v1/user", {
      headers: { apikey: serviceRoleKey, authorization: "Bearer " + accessToken }
    });
    const user = await userResponse.json().catch(() => ({}));
    if (!userResponse.ok || !user.id) {
      return textResponse(401, "Спочатку увійди у свій акаунт.");
    }
    await adminRequest(supabaseUrl, serviceRoleKey, "/auth/v1/admin/users/" + encodeURIComponent(user.id), {
      method: "PUT",
      body: JSON.stringify({ app_metadata: { ...(user.app_metadata || {}), role: "admin" } })
    });
    return jsonResponse(200, { ok: true });
  } catch (error) {
    console.error("Admin unlock failed:", error);
    return textResponse(500, "Внутрішня помилка сервера.");
  }
}

export const config = {
  path: "/auth/admin/unlock",
  method: "POST"
};
