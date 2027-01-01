import { getSupabaseEnv, jsonResponse } from "./_auth.mjs";

export default async function () {
  const { serviceRoleKey, adminPassword } = getSupabaseEnv();
  return jsonResponse(200, {
    ok: true,
    service: "labincoins",
    platform: "netlify",
    steamAuthConfigured: Boolean(serviceRoleKey),
    adminPasswordConfigured: Boolean(adminPassword)
  });
}

export const config = {
  path: "/health",
  method: "GET"
};
