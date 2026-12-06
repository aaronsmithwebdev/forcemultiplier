import type { EmailOtpType } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { resolveWorkspaceUser, safeAuthNext } from "@/lib/auth";
import { appUrl } from "@/lib/security";
import { supabaseForRoute } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_TYPES = new Set<EmailOtpType>([
  "invite",
  "recovery",
  "magiclink",
  "email",
]);

export async function GET(request: NextRequest) {
  const origin = appUrl();
  const params = request.nextUrl.searchParams;
  const tokenHash = params.get("token_hash");
  const type = params.get("type") as EmailOtpType | null;
  const next = params.get("next");

  if (!tokenHash || !type || !ALLOWED_TYPES.has(type)) {
    return NextResponse.redirect(`${origin}/login?error=invalid_link`);
  }

  const { client, applyCookies } = supabaseForRoute(request);
  const { data, error } = await client.auth.verifyOtp({
    token_hash: tokenHash,
    type,
  });

  if (error || !data.user) {
    return applyCookies(
      NextResponse.redirect(`${origin}/login?error=expired_link`),
    );
  }

  const resolved = await resolveWorkspaceUser(data.user, { touchSignIn: true });
  if (!resolved.ok) {
    await client.auth.signOut();
    return applyCookies(
      NextResponse.redirect(`${origin}/login?error=${resolved.reason}`),
    );
  }

  const fallback =
    type === "invite"
      ? "/reset-password?mode=invite"
      : type === "recovery"
        ? "/reset-password?mode=recovery"
        : resolved.session.role === "admin"
          ? "/connections"
          : "/audiences";

  const destination = safeAuthNext(next, fallback);
  return applyCookies(NextResponse.redirect(`${origin}${destination}`));
}
