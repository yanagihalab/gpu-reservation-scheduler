import { adminGatewayConfigured, getGpuUser } from "./gpu-access.mjs";

function gpuPageResponse(html, status = 200) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'",
      "Referrer-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

export async function showGpuDashboard(request, db, settings, { access, dashboard }) {
  const user = await getGpuUser(request, db, settings);
  if (user) return gpuPageResponse(dashboard);
  return gpuPageResponse(access.replace(" data-admin-login", adminGatewayConfigured(settings) ? "" : " hidden"));
}

export async function showGpuAdmin(request, db, settings, admin) {
  const user = await getGpuUser(request, db, settings);
  if (!user) {
    return new Response(null, {
      status: 303,
      headers: { Location: "/", "Cache-Control": "private, no-store" },
    });
  }
  if (user.kind !== "owner") {
    return gpuPageResponse(`<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<title>管理者画面</title>
<main>
  <h1>管理者のみアクセスできます</h1>
  <a href="/">GPU予約ページに戻る</a>
</main>
</html>`, 403);
  }
  return gpuPageResponse(admin);
}
