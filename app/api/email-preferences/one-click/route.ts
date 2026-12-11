import { NextRequest, NextResponse } from "next/server";
import { publicError } from "@/lib/errors";
import { preferenceEmail, unsubscribeAll } from "@/lib/preferences";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex",
};

// RFC 8058 one-click unsubscribe: mail servers POST directly with List-Unsubscribe=One-Click.
// Never unsubscribe on GET so email link scanners cannot trigger accidental opt-outs.
export async function POST(request: NextRequest) {
  try {
    const token = request.nextUrl.searchParams.get("token") ?? "";
    const sendId = request.nextUrl.searchParams.get("s")?.trim().slice(0, 100);
    const email = preferenceEmail(token);
    await unsubscribeAll(email, sendId || null, "one_click_unsubscribe");
    return NextResponse.json({ ok: true }, { status: 200, headers: HEADERS });
  } catch (error) {
    const result = publicError(error);
    return NextResponse.json(
      { error: result.error },
      { status: result.status, headers: HEADERS },
    );
  }
}

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token") ?? "";
  if (!token) {
    return NextResponse.json(
      { error: "Invalid preference link." },
      { status: 403, headers: HEADERS },
    );
  }
  const url = new URL(
    `/manage-email-preferences?token=${encodeURIComponent(token)}`,
    request.url,
  );
  return NextResponse.redirect(url, { status: 302, headers: HEADERS });
}
