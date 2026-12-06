import { NextRequest, NextResponse } from "next/server";
import {
  extractClientIp,
  resolveAndRecordFirstPartyClick,
} from "@/lib/campaign-tracking";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(
  request: NextRequest,
  context: {
    params: Promise<{ sendId: string; linkId: string; recipientKey: string }>;
  },
) {
  const { sendId, linkId, recipientKey } = await context.params;
  const resolved = await resolveAndRecordFirstPartyClick(
    sendId,
    linkId,
    recipientKey,
    {
      method: request.method,
      userAgent: request.headers.get("user-agent") ?? "",
      ip: extractClientIp(request.headers),
      headers: request.headers,
    },
  );
  if (!resolved) {
    return new NextResponse("Link not found.", {
      status: 404,
      headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
    });
  }
  return NextResponse.redirect(resolved.redirectUrl, {
    status: 302,
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    },
  });
}

export const GET = handle;
export const HEAD = handle;
