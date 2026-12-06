import { ImageResponse } from "next/og";
import { SOCIAL_ICON_GLYPHS } from "@templatical/types";
import {
  contrastingGlyphColor,
  isCustomSocialStyle,
  isSocialPlatform,
  normalizeHexColor,
  type CustomSocialStyle,
} from "@/lib/custom-social-icons";

export const runtime = "nodejs";

const ICON_CANVAS_PX = 96;

const IMAGE_HEADERS = {
  "Content-Type": "image/png",
  "Cache-Control": "public, max-age=31536000, immutable",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex",
};

function badgeBorderRadius(style: CustomSocialStyle): number {
  switch (style) {
    case "circle":
      return ICON_CANVAS_PX / 2;
    case "rounded":
      return 24;
    case "square":
      return 0;
    default:
      return 12;
  }
}

async function handle(
  request: Request,
  context: {
    params: Promise<{ style: string; color: string; platform: string }>;
  },
) {
  const { style, color, platform: rawPlatform } = await context.params;
  if (!rawPlatform.endsWith(".png"))
    return new Response("Not found", { status: 404 });
  const platform = rawPlatform.slice(0, -4);
  if (!isCustomSocialStyle(style) || !isSocialPlatform(platform))
    return new Response("Not found", { status: 404 });
  const hex = normalizeHexColor(color);
  if (!hex) return new Response("Invalid color", { status: 400 });

  if (request.method === "HEAD")
    return new Response(null, { status: 200, headers: IMAGE_HEADERS });

  const fill = `#${hex}`;
  const glyph = SOCIAL_ICON_GLYPHS[platform];
  const glyphFill =
    style === "plain" || style === "outlined"
      ? fill
      : contrastingGlyphColor(hex);
  const glyphSize = style === "plain" ? 84 : 56;
  const containerStyle =
    style === "plain"
      ? { backgroundColor: "transparent" }
      : style === "outlined"
        ? {
            backgroundColor: "transparent",
            border: `6px solid ${fill}`,
            borderRadius: badgeBorderRadius(style),
          }
        : {
            backgroundColor: fill,
            borderRadius: badgeBorderRadius(style),
          };

  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        ...containerStyle,
      }}
    >
      <svg width={glyphSize} height={glyphSize} viewBox="0 0 24 24">
        <path d={glyph.path} fill={glyphFill} />
      </svg>
    </div>,
    {
      width: ICON_CANVAS_PX,
      height: ICON_CANVAS_PX,
      headers: IMAGE_HEADERS,
    },
  );
}

export const GET = handle;
export const HEAD = handle;
