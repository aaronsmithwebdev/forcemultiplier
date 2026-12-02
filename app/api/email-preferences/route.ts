import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { publicError } from "@/lib/errors";
import { checkOrigin } from "@/lib/security";
import {
  preferenceEmail,
  setCategoryPreference,
  subscriberPreferences,
  unsubscribeAll,
} from "@/lib/preferences";

const tokenInput = z.string().min(1).max(1000);
const response = (data: unknown, status = 200) =>
  NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    },
  });

export async function GET(request: NextRequest) {
  try {
    const email = preferenceEmail(
      tokenInput.parse(request.nextUrl.searchParams.get("token")),
    );
    return response(await subscriberPreferences(email));
  } catch (error) {
    const result = publicError(error);
    return response({ error: result.error }, result.status);
  }
}

export async function POST(request: NextRequest) {
  try {
    checkOrigin(request);
    const data = z
      .discriminatedUnion("action", [
        z.object({
          action: z.literal("category"),
          token: tokenInput,
          categoryId: z.string().min(1).max(100),
          optedIn: z.boolean(),
        }),
        z.object({ action: z.literal("unsubscribe_all"), token: tokenInput }),
      ])
      .parse(await request.json());
    const email = preferenceEmail(data.token);
    return response(
      data.action === "category"
        ? await setCategoryPreference(
            email,
            data.categoryId,
            data.optedIn,
            "subscriber",
          )
        : await unsubscribeAll(email),
    );
  } catch (error) {
    const result = publicError(error);
    return response({ error: result.error }, result.status);
  }
}
