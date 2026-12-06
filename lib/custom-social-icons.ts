import {
  SOCIAL_ICON_GLYPHS,
  type CustomBlock,
  type CustomBlockDefinition,
  type SocialPlatform,
} from "@templatical/types";

export const CUSTOM_SOCIAL_BLOCK_TYPE = "social-color";

export const CUSTOM_SOCIAL_STYLES = [
  "plain",
  "outlined",
  "circle",
  "rounded",
  "solid",
  "square",
] as const;

export type CustomSocialStyle = (typeof CUSTOM_SOCIAL_STYLES)[number];

export const CUSTOM_SOCIAL_SIZES = {
  small: 24,
  medium: 32,
  large: 48,
} as const;

export type CustomSocialSize = keyof typeof CUSTOM_SOCIAL_SIZES;

export const SOCIAL_PLATFORM_LABELS: Record<SocialPlatform, string> = {
  facebook: "Facebook",
  twitter: "X (Twitter)",
  instagram: "Instagram",
  linkedin: "LinkedIn",
  youtube: "YouTube",
  tiktok: "TikTok",
  pinterest: "Pinterest",
  email: "Email",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  discord: "Discord",
  snapchat: "Snapchat",
  reddit: "Reddit",
  github: "GitHub",
  dribbble: "Dribbble",
  behance: "Behance",
  website: "Website",
};

const PLATFORM_OPTIONS = (
  Object.keys(SOCIAL_PLATFORM_LABELS) as SocialPlatform[]
).map((value) => ({ value, label: SOCIAL_PLATFORM_LABELS[value] }));

const STYLE_SET = new Set<string>(CUSTOM_SOCIAL_STYLES);
const ALIGN_SET = new Set(["left", "center", "right"]);

export function isSocialPlatform(value: unknown): value is SocialPlatform {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(SOCIAL_ICON_GLYPHS, value)
  );
}

export function isCustomSocialStyle(
  value: unknown,
): value is CustomSocialStyle {
  return typeof value === "string" && STYLE_SET.has(value);
}

export function normalizeHexColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{3}$/.test(raw))
    return `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`;
  if (/^[0-9a-f]{6}$/.test(raw)) return raw;
  return null;
}

export function contrastingGlyphColor(hex6: string): "#111827" | "#ffffff" {
  const r = parseInt(hex6.slice(0, 2), 16);
  const g = parseInt(hex6.slice(2, 4), 16);
  const b = parseInt(hex6.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.65 ? "#111827" : "#ffffff";
}

export function socialIconPath(
  style: CustomSocialStyle,
  hex6: string,
  platform: SocialPlatform,
) {
  return `/api/social-icon/${style}/${hex6}/${platform}.png`;
}

function escapeAttr(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function safeIconHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\{\{[^}]+\}\}$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (["http:", "https:", "mailto:"].includes(parsed.protocol))
      return trimmed;
  } catch {
    return null;
  }
  return null;
}

function resolveSizePx(value: unknown): number {
  if (typeof value === "string" && value in CUSTOM_SOCIAL_SIZES)
    return CUSTOM_SOCIAL_SIZES[value as CustomSocialSize];
  return CUSTOM_SOCIAL_SIZES.medium;
}

function resolveSpacingPx(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 10;
  return Math.max(0, Math.min(48, Math.round(n)));
}

export function renderCustomSocialIconsHtml(
  fieldValues: Record<string, unknown>,
  baseOrigin = "",
): string {
  const rawIcons = Array.isArray(fieldValues.icons) ? fieldValues.icons : [];
  const icons = rawIcons.filter(
    (item): item is { platform: SocialPlatform; url?: unknown } =>
      Boolean(
        item &&
        typeof item === "object" &&
        isSocialPlatform((item as { platform?: unknown }).platform),
      ),
  );
  if (!icons.length) return "";

  const style: CustomSocialStyle = isCustomSocialStyle(fieldValues.iconStyle)
    ? fieldValues.iconStyle
    : "plain";
  const hex = normalizeHexColor(fieldValues.color) ?? "ffffff";
  const sizePx = resolveSizePx(fieldValues.iconSize);
  const spacingPx = resolveSpacingPx(fieldValues.spacing);
  const align =
    typeof fieldValues.align === "string" && ALIGN_SET.has(fieldValues.align)
      ? fieldValues.align
      : "center";
  const origin = baseOrigin.replace(/\/$/, "");

  const cells = icons
    .map((icon, index) => {
      const src = `${origin}${socialIconPath(style, hex, icon.platform)}`;
      const alt = SOCIAL_PLATFORM_LABELS[icon.platform];
      const padRight = index === icons.length - 1 ? 0 : spacingPx;
      const img = `<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}" width="${sizePx}" height="${sizePx}" data-social-icon="true" style="display:block;border:0;outline:none;text-decoration:none;width:${sizePx}px;height:${sizePx}px;" />`;
      const href = safeIconHref(icon.url);
      const inner = href
        ? `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;border:0;display:inline-block;">${img}</a>`
        : img;
      return `<td style="padding:0 ${padRight}px 0 0;vertical-align:middle;">${inner}</td>`;
    })
    .join("");

  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;"><tr><td align="${align}" style="padding:0;font-size:0;line-height:0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${align}" style="border-collapse:collapse;display:inline-table;"><tr>${cells}</tr></table></td></tr></table>`;
}

export function renderCustomBlockHtml(
  block: CustomBlock,
  baseOrigin: string,
): string | undefined {
  if (block.customType === CUSTOM_SOCIAL_BLOCK_TYPE)
    return renderCustomSocialIconsHtml(block.fieldValues, baseOrigin);
  return block.renderedHtml;
}

const LIQUID_TEMPLATE = `{%- assign hex = color | default: '#ffffff' | remove: '#' | downcase | strip -%}
{%- if hex == '' -%}{%- assign hex = 'ffffff' -%}{%- endif -%}
{%- assign style = iconStyle | default: 'plain' -%}
{%- assign sizePx = 32 -%}
{%- if iconSize == 'small' -%}{%- assign sizePx = 24 -%}{%- elsif iconSize == 'large' -%}{%- assign sizePx = 48 -%}{%- endif -%}
{%- assign gap = spacing | default: 10 -%}
{%- assign alignment = align | default: 'center' -%}
{%- if icons.size > 0 -%}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;"><tr><td align="{{ alignment }}" style="padding:0;font-size:0;line-height:0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" align="{{ alignment }}" style="border-collapse:collapse;display:inline-table;"><tr>
{%- for item in icons -%}
{%- assign platform = item.platform | default: 'facebook' -%}
{%- assign padRight = gap -%}{%- if forloop.last -%}{%- assign padRight = 0 -%}{%- endif -%}
<td style="padding:0 {{ padRight }}px 0 0;vertical-align:middle;">
{%- if item.url != blank -%}<a href="{{ item.url | escape }}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;border:0;display:inline-block;">{%- endif -%}
<img src="/api/social-icon/{{ style }}/{{ hex }}/{{ platform }}.png" alt="{{ platform | escape }}" width="{{ sizePx }}" height="{{ sizePx }}" data-social-icon="true" style="display:block;border:0;outline:none;text-decoration:none;width:{{ sizePx }}px;height:{{ sizePx }}px;" />
{%- if item.url != blank -%}</a>{%- endif -%}
</td>
{%- endfor -%}
</tr></table></td></tr></table>
{%- else -%}
<div style="text-align:center;color:#6b7280;font-size:13px;padding:8px 0;">Add social icons in the sidebar</div>
{%- endif -%}`;

const CUSTOM_SOCIAL_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>`;

export const CUSTOM_SOCIAL_BLOCK: CustomBlockDefinition = {
  type: CUSTOM_SOCIAL_BLOCK_TYPE,
  name: "Social (Custom Color)",
  icon: CUSTOM_SOCIAL_ICON_SVG,
  description:
    "Social icons with a color picker (supports white and any custom hex color).",
  defaultStyles: {
    padding: { top: 10, right: 20, bottom: 10, left: 20 },
  },
  fields: [
    {
      key: "icons",
      label: "Icons",
      type: "repeatable",
      minItems: 1,
      maxItems: 12,
      default: [
        { platform: "facebook", url: "" },
        { platform: "twitter", url: "" },
        { platform: "instagram", url: "" },
        { platform: "linkedin", url: "" },
      ],
      fields: [
        {
          key: "platform",
          label: "Platform",
          type: "select",
          default: "facebook",
          options: PLATFORM_OPTIONS,
        },
        {
          key: "url",
          label: "Link URL",
          type: "text",
          placeholder: "https://...",
          default: "",
        },
      ],
    },
    {
      key: "color",
      label: "Icon color",
      type: "color",
      default: "#ffffff",
      presets: [
        "#ffffff",
        "#111827",
        "#1d3029",
        "#5f6e66",
        "#1877f2",
        "#e4405f",
        "#0a66c2",
      ],
      allowCustom: true,
    },
    {
      key: "iconStyle",
      label: "Style",
      type: "select",
      default: "plain",
      options: [
        { value: "plain", label: "Icon only" },
        { value: "outlined", label: "Outlined" },
        { value: "circle", label: "Circle" },
        { value: "rounded", label: "Rounded" },
        { value: "solid", label: "Solid" },
        { value: "square", label: "Square" },
      ],
    },
    {
      key: "iconSize",
      label: "Size",
      type: "select",
      default: "medium",
      options: [
        { value: "small", label: "Small (24px)" },
        { value: "medium", label: "Medium (32px)" },
        { value: "large", label: "Large (48px)" },
      ],
    },
    {
      key: "spacing",
      label: "Spacing (px)",
      type: "number",
      default: 10,
      min: 0,
      max: 48,
      step: 2,
    },
    {
      key: "align",
      label: "Alignment",
      type: "select",
      default: "center",
      options: [
        { value: "left", label: "Left" },
        { value: "center", label: "Center" },
        { value: "right", label: "Right" },
      ],
    },
  ],
  template: LIQUID_TEMPLATE,
};

export const TEMPLATICAL_CUSTOM_BLOCKS: CustomBlockDefinition[] = [
  CUSTOM_SOCIAL_BLOCK,
];
