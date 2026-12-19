import { NextRequest, NextResponse } from "next/server";
import { extractClientIp, TRACKING_PIXEL_GIF } from "@/lib/campaign-tracking";
import { recordJourneyOpen } from "@/lib/journeys/tracking";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PIXEL_HEADERS = {
  "Content-Type": "image/gif",
  "Content-Length": String(TRACKING_PIXEL_GIF.byteLength),
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  Expires: "0",
  "X-Robots-Tag": "noindex",
};

async function handle(
  request: NextRequest,
  context: { params: Promise<{ deliveryId: string; recipientKey: string }> },
) {
  const { deliveryId, recipientKey } = await context.params;
  try {
    await recordJourneyOpen(deliveryId, recipientKey, {
      method: request.method,
      userAgent: request.headers.get("user-agent") ?? "",
      ip: extractClientIp(request.headers),
      headers: request.headers,
    });
  } catch {
    // Always return the 1x1 transparent GIF even if logging fails.
  }
  return new NextResponse(
    request.method === "HEAD" ? null : TRACKING_PIXEL_GIF,
    { status: 200, headers: PIXEL_HEADERS },
  );
}

export const GET = handle;
export const HEAD = handle;
