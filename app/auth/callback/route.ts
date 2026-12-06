import { NextRequest, NextResponse } from "next/server";
import { resolveWorkspaceUser, safeAuthNext } from "@/lib/auth";
import { appUrl } from "@/lib/security";
import { supabaseForRoute } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const origin = appUrl();
  const params = request.nextUrl.searchParams;
  const code = params.get("code");
  const next = params.get("next");

  if (params.get("error") || !code) {
    const reason = params.get("error_description") || "oauth_failed";
    return NextResponse.redirect(
      `${origin}/login?error=${encodeURIComponent(reason)}`,
    );
  }

  const { client, applyCookies } = supabaseForRoute(request);
  const { data, error } = await client.auth.exchangeCodeForSession(code);
  if (error || !data.user) {
    return applyCookies(
      NextResponse.redirect(`${origin}/login?error=oauth_failed`),
    );
  }

  const resolved = await resolveWorkspaceUser(data.user, { touchSignIn: true });
  if (!resolved.ok) {
    await client.auth.signOut();
    return applyCookies(
      NextResponse.redirect(`${origin}/login?error=${resolved.reason}`),
    );
  }

  const destination = safeAuthNext(
    next,
    resolved.session.role === "admin" ? "/connections" : "/audiences",
  );
  return applyCookies(NextResponse.redirect(`${origin}${destination}`));
}
