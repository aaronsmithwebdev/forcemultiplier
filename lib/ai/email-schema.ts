import { randomUUID } from "node:crypto";
import { lintTemplate } from "@templatical/quality";
import {
  createDefaultTemplateContent,
  type Block,
  type BorderSideValue,
  type BorderStyle,
  type BorderValue,
  type ButtonBlock,
  type ColumnLayout,
  type DividerBlock,
  type HeadingLevel,
  type ImageBlock,
  type ParagraphBlock,
  type SectionBlock,
  type SectionWrapper,
  type SpacerBlock,
  type SpacingValue,
  type TableBlock,
  type TemplateContent,
  type TemplateSettings,
  type TitleBlock,
} from "@templatical/types";
import { renderCampaignHtml, renderEmailHtml } from "../campaign-email";
import { isWorkspaceAssetUrl } from "./media";

const VALID_COLUMNS = new Set<ColumnLayout>(["1", "2", "3", "2-1", "1-2"]);
const VALID_ALIGN = new Set(["left", "center", "right"]);
const VALID_LINE_STYLES = new Set(["solid", "dashed", "dotted"]);
const HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

function num(value: unknown, fallback: number, min = 0, max = 2000): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function normalizeColor(
  value: unknown,
  fallback?: string,
  allowTransparent = false,
): string | undefined {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (allowTransparent && trimmed.toLowerCase() === "transparent") {
    return "transparent";
  }
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toLowerCase();
  return fallback;
}

function normalizeSpacing(
  value: unknown,
  fallback: SpacingValue = { top: 0, right: 0, bottom: 0, left: 0 },
): SpacingValue {
  if (typeof value === "number" && Number.isFinite(value)) {
    const px = num(value, 0, 0, 200);
    return { top: px, right: px, bottom: px, left: px };
  }
  if (!value || typeof value !== "object") return { ...fallback };
  const obj = value as Record<string, unknown>;
  return {
    top: num(obj.top, fallback.top, 0, 200),
    right: num(obj.right, fallback.right, 0, 200),
    bottom: num(obj.bottom, fallback.bottom, 0, 200),
    left: num(obj.left, fallback.left, 0, 200),
  };
}

function normalizeBorderSide(value: unknown): BorderSideValue {
  if (!value || typeof value !== "object") {
    return { width: 0, style: "solid", color: "#cccccc" };
  }
  const obj = value as Record<string, unknown>;
  const width = num(obj.width, 0, 0, 16);
  const style: BorderStyle =
    typeof obj.style === "string" && VALID_LINE_STYLES.has(obj.style)
      ? (obj.style as BorderStyle)
      : "solid";
  const color = normalizeColor(obj.color, "#cccccc") ?? "#cccccc";
  return { width, style, color };
}

function normalizeBorder(value: unknown): BorderValue | undefined {
  if (!value || typeof value !== "object") return undefined;
  const obj = value as Record<string, unknown>;
  const border: BorderValue = {
    top: normalizeBorderSide(obj.top),
    right: normalizeBorderSide(obj.right),
    bottom: normalizeBorderSide(obj.bottom),
    left: normalizeBorderSide(obj.left),
  };
  if (
    border.top.width === 0 &&
    border.right.width === 0 &&
    border.bottom.width === 0 &&
    border.left.width === 0
  ) {
    return undefined;
  }
  return border;
}

function normalizeSectionWrapper(value: unknown): SectionWrapper | undefined {
  if (!value || typeof value !== "object") return undefined;
  const obj = value as Record<string, unknown>;
  const backgroundColor = normalizeColor(obj.backgroundColor);
  const padding =
    obj.padding !== undefined ? normalizeSpacing(obj.padding) : undefined;
  const borderRadius =
    typeof obj.borderRadius === "number" && obj.borderRadius > 0
      ? num(obj.borderRadius, 0, 0, 32)
      : undefined;
  if (!backgroundColor && !padding && !borderRadius) return undefined;
  return {
    ...(backgroundColor ? { backgroundColor } : {}),
    ...(padding ? { padding } : {}),
    ...(borderRadius ? { borderRadius } : {}),
  };
}

function normalizeAlign(
  value: unknown,
  fallback: "left" | "center" | "right" = "left",
): "left" | "center" | "right" {
  return typeof value === "string" && VALID_ALIGN.has(value)
    ? (value as "left" | "center" | "right")
    : fallback;
}

function sanitizeLinkUrl(
  value: unknown,
  fallback = "https://example.org",
): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  if (/^\{\{\s*contact\.[A-Za-z0-9_.]+(?:\s*\|[^}]*)?\s*\}\}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (["https:", "http:", "mailto:"].includes(parsed.protocol)) {
      return trimmed;
    }
  } catch {
    // Reject invalid protocols or malformed URLs.
  }
  return fallback;
}

function sanitizeParagraphHtml(value: unknown): string {
  if (typeof value !== "string") return "<p></p>";
  const cleaned = value
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "")
    .trim();
  if (!cleaned) return "<p></p>";
  if (/^<(?:p|ul|ol|blockquote|h[1-6])\b/i.test(cleaned)) {
    return cleaned;
  }
  const paragraphs = cleaned
    .split(/\n{2,}/)
    .map((part) => `<p>${part.replace(/\n/g, "<br />")}</p>`)
    .join("");
  return paragraphs || "<p></p>";
}

export function collectImageUrls(
  content: TemplateContent | null | undefined,
): Set<string> {
  const urls = new Set<string>();
  if (!content || !Array.isArray(content.blocks)) return urls;
  const visit = (blocks: readonly Block[]) => {
    for (const block of blocks) {
      if (block.type === "image" && block.src) urls.add(block.src);
      else if (block.type === "video" && block.thumbnailUrl)
        urls.add(block.thumbnailUrl);
      else if (block.type === "section") {
        for (const col of block.children) visit(col);
      } else if (block.type === "wrapper") {
        visit(block.children);
      }
    }
  };
  visit(content.blocks);
  return urls;
}

function columnCountFor(layout: ColumnLayout): number {
  if (layout === "3") return 3;
  if (layout === "2" || layout === "2-1" || layout === "1-2") return 2;
  return 1;
}

export type NormalizationContext = {
  allowedImageUrls: ReadonlySet<string>;
  warnings: string[];
  seenIds: Set<string>;
};

function uniqueId(raw: unknown, seenIds: Set<string>): string {
  const candidate =
    typeof raw === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(raw.trim())
      ? raw.trim()
      : "";
  if (candidate && !seenIds.has(candidate)) {
    seenIds.add(candidate);
    return candidate;
  }
  const next = randomUUID();
  seenIds.add(next);
  return next;
}

function isAllowedImageSrc(
  src: string,
  allowedImageUrls: ReadonlySet<string>,
): boolean {
  if (allowedImageUrls.has(src)) return true;
  if (isWorkspaceAssetUrl(src)) return true;
  return false;
}

function normalizeLeafBlock(
  raw: Record<string, unknown>,
  ctx: NormalizationContext,
): Block | null {
  const type = typeof raw.type === "string" ? raw.type : "";
  const id = uniqueId(raw.id, ctx.seenIds);
  const rawStyles =
    raw.styles && typeof raw.styles === "object"
      ? (raw.styles as Record<string, unknown>)
      : {};
  const baseBg = normalizeColor(rawStyles.backgroundColor);

  if (type === "title") {
    const levelRaw = num(raw.level, 2, 1, 4) as HeadingLevel;
    const block: TitleBlock = {
      id,
      type: "title",
      content: typeof raw.content === "string" ? raw.content.trim() : "",
      level: levelRaw,
      textAlign: normalizeAlign(raw.textAlign, "left"),
      ...(normalizeColor(raw.color)
        ? { color: normalizeColor(raw.color) }
        : {}),
      ...(typeof raw.fontFamily === "string" && raw.fontFamily.trim()
        ? { fontFamily: raw.fontFamily.trim() }
        : {}),
      styles: {
        padding: normalizeSpacing(rawStyles.padding, {
          top: 8,
          right: 16,
          bottom: 8,
          left: 16,
        }),
        ...(baseBg ? { backgroundColor: baseBg } : {}),
      },
    };
    return block;
  }

  if (type === "paragraph") {
    const block: ParagraphBlock = {
      id,
      type: "paragraph",
      content: sanitizeParagraphHtml(raw.content),
      ...(typeof raw.paragraphSpacing === "number" &&
      Number.isFinite(raw.paragraphSpacing)
        ? { paragraphSpacing: num(raw.paragraphSpacing, 8, 0, 48) }
        : {}),
      styles: {
        padding: normalizeSpacing(rawStyles.padding, {
          top: 8,
          right: 16,
          bottom: 8,
          left: 16,
        }),
        ...(baseBg ? { backgroundColor: baseBg } : {}),
      },
    };
    return block;
  }

  if (type === "image") {
    const src = typeof raw.src === "string" ? raw.src.trim() : "";
    if (!src || !isAllowedImageSrc(src, ctx.allowedImageUrls)) {
      ctx.warnings.push(
        `Skipped an image block with an unverified image URL ("${src || "empty"}"). Use generate_banner_image or list_media_assets first.`,
      );
      return null;
    }
    const width: number | "full" =
      raw.width === "full" || raw.width === undefined
        ? "full"
        : num(raw.width, 600, 40, 600);
    const block: ImageBlock = {
      id,
      type: "image",
      src,
      alt:
        typeof raw.alt === "string" && raw.alt.trim()
          ? raw.alt.trim().slice(0, 240)
          : "Email illustration",
      width,
      align: normalizeAlign(raw.align, "center"),
      ...(typeof raw.borderRadius === "number" && raw.borderRadius > 0
        ? { borderRadius: num(raw.borderRadius, 0, 0, 48) }
        : {}),
      ...(normalizeBorder(raw.border)
        ? { border: normalizeBorder(raw.border) }
        : {}),
      ...(typeof raw.linkUrl === "string" && raw.linkUrl.trim()
        ? { linkUrl: sanitizeLinkUrl(raw.linkUrl) }
        : {}),
      styles: {
        padding: normalizeSpacing(rawStyles.padding, {
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
        }),
        ...(baseBg ? { backgroundColor: baseBg } : {}),
      },
    };
    return block;
  }

  if (type === "button") {
    const block: ButtonBlock = {
      id,
      type: "button",
      text:
        typeof raw.text === "string" && raw.text.trim()
          ? raw.text.trim().slice(0, 80)
          : "Learn more",
      url: sanitizeLinkUrl(raw.url),
      openInNewTab: raw.openInNewTab !== false,
      backgroundColor:
        normalizeColor(raw.backgroundColor, "#256248", true) ?? "#256248",
      textColor: normalizeColor(raw.textColor, "#ffffff") ?? "#ffffff",
      borderRadius: num(raw.borderRadius, 6, 0, 48),
      ...(normalizeBorder(raw.border)
        ? { border: normalizeBorder(raw.border) }
        : {}),
      fontSize: num(raw.fontSize, 15, 11, 28),
      buttonPadding: normalizeSpacing(raw.buttonPadding, {
        top: 12,
        right: 24,
        bottom: 12,
        left: 24,
      }),
      align: normalizeAlign(raw.align, "center"),
      ...(raw.width === "full"
        ? { width: "full" as const }
        : typeof raw.width === "number"
          ? { width: num(raw.width, 220, 80, 600) }
          : {}),
      styles: {
        padding: normalizeSpacing(rawStyles.padding, {
          top: 12,
          right: 16,
          bottom: 12,
          left: 16,
        }),
        ...(baseBg ? { backgroundColor: baseBg } : {}),
      },
    };
    return block;
  }

  if (type === "divider") {
    const lineStyle =
      typeof raw.lineStyle === "string" && VALID_LINE_STYLES.has(raw.lineStyle)
        ? (raw.lineStyle as DividerBlock["lineStyle"])
        : "solid";
    const block: DividerBlock = {
      id,
      type: "divider",
      lineStyle,
      color: normalizeColor(raw.color, "#e4e9e2") ?? "#e4e9e2",
      thickness: num(raw.thickness, 1, 1, 8),
      width:
        raw.width === "full" || raw.width === undefined
          ? "full"
          : typeof raw.width === "string" && /^\d{1,3}%$/.test(raw.width)
            ? (raw.width as `${number}%`)
            : num(raw.width, 600, 40, 600),
      styles: {
        padding: normalizeSpacing(rawStyles.padding, {
          top: 12,
          right: 16,
          bottom: 12,
          left: 16,
        }),
        ...(baseBg ? { backgroundColor: baseBg } : {}),
      },
    };
    return block;
  }

  if (type === "spacer") {
    const block: SpacerBlock = {
      id,
      type: "spacer",
      height: num(raw.height, 20, 4, 120),
      styles: {
        padding: normalizeSpacing(rawStyles.padding),
        ...(baseBg ? { backgroundColor: baseBg } : {}),
      },
    };
    return block;
  }

  if (type === "table" && Array.isArray(raw.rows) && raw.rows.length > 0) {
    const rows = raw.rows
      .filter((r): r is Record<string, unknown> =>
        Boolean(r && typeof r === "object"),
      )
      .map((row) => ({
        id: uniqueId(row.id, ctx.seenIds),
        cells: Array.isArray(row.cells)
          ? row.cells.map((cell) => {
              const cellObj =
                cell && typeof cell === "object"
                  ? (cell as Record<string, unknown>)
                  : { content: String(cell ?? "") };
              return {
                id: uniqueId(cellObj.id, ctx.seenIds),
                content:
                  typeof cellObj.content === "string"
                    ? cellObj.content.trim()
                    : "",
              };
            })
          : [],
      }))
      .filter((row) => row.cells.length > 0);
    if (!rows.length) return null;
    const block: TableBlock = {
      id,
      type: "table",
      rows,
      hasHeaderRow: raw.hasHeaderRow !== false,
      ...(normalizeColor(raw.headerBackgroundColor)
        ? { headerBackgroundColor: normalizeColor(raw.headerBackgroundColor) }
        : { headerBackgroundColor: "#f6f7f4" }),
      borderColor: normalizeColor(raw.borderColor, "#e4e9e2") ?? "#e4e9e2",
      borderWidth: num(raw.borderWidth, 1, 0, 4),
      cellPadding: num(raw.cellPadding, 10, 4, 24),
      fontSize: num(raw.fontSize, 14, 11, 20),
      textAlign: normalizeAlign(raw.textAlign, "left"),
      styles: {
        padding: normalizeSpacing(rawStyles.padding, {
          top: 8,
          right: 16,
          bottom: 8,
          left: 16,
        }),
        ...(baseBg ? { backgroundColor: baseBg } : {}),
      },
    };
    return block;
  }

  if (type === "html") {
    ctx.warnings.push(
      "Skipped a raw HTML block so the email remains visually editable.",
    );
    return null;
  }

  return null;
}

function normalizeSection(
  raw: Record<string, unknown>,
  ctx: NormalizationContext,
): SectionBlock | null {
  const layout: ColumnLayout =
    typeof raw.columns === "string" &&
    VALID_COLUMNS.has(raw.columns as ColumnLayout)
      ? (raw.columns as ColumnLayout)
      : "1";
  const expectedCols = columnCountFor(layout);
  const rawChildren = Array.isArray(raw.children) ? raw.children : [];
  const children: Block[][] = [];
  for (let col = 0; col < expectedCols; col++) {
    const colRaw = Array.isArray(rawChildren[col]) ? rawChildren[col] : [];
    const colBlocks: Block[] = [];
    for (const item of colRaw) {
      if (!item || typeof item !== "object") continue;
      const normalized = normalizeLeafBlock(
        item as Record<string, unknown>,
        ctx,
      );
      if (normalized) colBlocks.push(normalized);
    }
    children.push(colBlocks);
  }
  if (children.every((col) => col.length === 0)) return null;

  const rawStyles =
    raw.styles && typeof raw.styles === "object"
      ? (raw.styles as Record<string, unknown>)
      : {};
  const bg = normalizeColor(rawStyles.backgroundColor);

  const border = normalizeBorder(raw.border);
  const wrapper = normalizeSectionWrapper(raw.wrapper);

  const section: SectionBlock = {
    id: uniqueId(raw.id, ctx.seenIds),
    type: "section",
    columns: layout,
    children,
    ...(raw.stackOnMobile === false ? { stackOnMobile: false } : {}),
    ...(typeof raw.borderRadius === "number" && raw.borderRadius > 0
      ? { borderRadius: num(raw.borderRadius, 0, 0, 32) }
      : {}),
    ...(border ? { border } : {}),
    ...(wrapper ? { wrapper } : {}),
    styles: {
      padding: normalizeSpacing(rawStyles.padding, {
        top: 16,
        right: 16,
        bottom: 16,
        left: 16,
      }),
      ...(bg ? { backgroundColor: bg } : {}),
    },
  };
  return section;
}

export function normalizeTemplateSettings(
  raw: unknown,
  current?: TemplateSettings,
): TemplateSettings {
  const base = current ?? createDefaultTemplateContent().settings;
  if (!raw || typeof raw !== "object") return { ...base };
  const obj = raw as Record<string, unknown>;
  const linkColor = normalizeColor(obj.linkColor, base.linkColor);
  return {
    ...base,
    backgroundColor:
      normalizeColor(obj.backgroundColor, base.backgroundColor) ??
      base.backgroundColor,
    width: num(obj.width ?? obj.contentWidth, base.width || 600, 480, 680),
    fontFamily:
      typeof obj.fontFamily === "string" && obj.fontFamily.trim()
        ? obj.fontFamily.trim()
        : base.fontFamily,
    textColor: normalizeColor(obj.textColor, base.textColor) ?? base.textColor,
    ...(linkColor ? { linkColor } : {}),
    linkUnderline:
      typeof obj.linkUnderline === "boolean"
        ? obj.linkUnderline
        : base.linkUnderline,
    locale:
      typeof obj.locale === "string" && obj.locale.trim()
        ? obj.locale.trim().slice(0, 16)
        : base.locale,
    ...(typeof obj.preheaderText === "string"
      ? { preheaderText: obj.preheaderText.trim().slice(0, 160) }
      : base.preheaderText
        ? { preheaderText: base.preheaderText }
        : {}),
  };
}

export function normalizeAiTemplateContent(
  raw: unknown,
  options: {
    currentContent?: TemplateContent;
    allowedImageUrls: ReadonlySet<string>;
  },
): { content: TemplateContent; warnings: string[] } {
  const ctx: NormalizationContext = {
    allowedImageUrls: options.allowedImageUrls,
    warnings: [],
    seenIds: new Set(),
  };
  const obj =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const settings = normalizeTemplateSettings(
    obj.settings,
    options.currentContent?.settings,
  );
  const rawBlocks = Array.isArray(obj.blocks) ? obj.blocks : [];
  const blocks: Block[] = [];

  for (const item of rawBlocks) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (record.type === "section") {
      const section = normalizeSection(record, ctx);
      if (section) blocks.push(section);
    } else {
      // Wrap stray top-level leaf blocks in a 1-column section so Templatical & MJML render cleanly.
      const leaf = normalizeLeafBlock(record, ctx);
      if (leaf) {
        blocks.push({
          id: uniqueId(undefined, ctx.seenIds),
          type: "section",
          columns: "1",
          children: [[leaf]],
          styles: {
            padding: { top: 8, right: 16, bottom: 8, left: 16 },
          },
        });
      }
    }
  }

  return {
    content: { settings, blocks },
    warnings: ctx.warnings,
  };
}

export type DesignPatchInput = {
  mode: "replace" | "patch";
  summary: string;
  settings?: Record<string, unknown>;
  blocks?: unknown[];
  operations?: {
    action: "insert_section" | "replace_section" | "remove_section";
    index?: number;
    sectionId?: string;
    section?: Record<string, unknown>;
  }[];
};

export function applyAiDesignUpdate(
  current: TemplateContent,
  input: DesignPatchInput,
  allowedImageUrls: ReadonlySet<string>,
): { content: TemplateContent; warnings: string[] } {
  if (input.mode === "replace" || !input.operations?.length) {
    return normalizeAiTemplateContent(
      {
        settings: input.settings ?? current.settings,
        blocks: input.blocks ?? current.blocks,
      },
      { currentContent: current, allowedImageUrls },
    );
  }

  const next: TemplateContent = JSON.parse(JSON.stringify(current));
  next.settings = normalizeTemplateSettings(input.settings, next.settings);
  const warnings: string[] = [];
  const seenIds = new Set<string>();
  const collectIds = (blocks: Block[]) => {
    for (const block of blocks) {
      seenIds.add(block.id);
      if (block.type === "section") {
        for (const col of block.children) collectIds(col);
      } else if (block.type === "wrapper") {
        collectIds(block.children);
      }
    }
  };
  collectIds(next.blocks);

  for (const op of input.operations) {
    if (op.action === "remove_section" && op.sectionId) {
      next.blocks = next.blocks.filter((b) => b.id !== op.sectionId);
      continue;
    }
    if (op.action === "replace_section" && op.sectionId && op.section) {
      const idx = next.blocks.findIndex((b) => b.id === op.sectionId);
      if (idx !== -1) {
        // Allow reusing the replaced section's ID.
        seenIds.delete(op.sectionId);
        const section = normalizeSection(
          { ...op.section, id: op.sectionId },
          { allowedImageUrls, warnings, seenIds },
        );
        if (section) next.blocks[idx] = section;
      }
      continue;
    }
    if (op.action === "insert_section" && op.section) {
      const section = normalizeSection(op.section, {
        allowedImageUrls,
        warnings,
        seenIds,
      });
      if (section) {
        const idx =
          typeof op.index === "number" && Number.isFinite(op.index)
            ? Math.max(0, Math.min(next.blocks.length, Math.round(op.index)))
            : next.blocks.length;
        next.blocks.splice(idx, 0, section);
      }
    }
  }

  return { content: next, warnings };
}

export async function validateEmailDesign(
  content: TemplateContent,
  footerContent: TemplateContent | null = null,
): Promise<{
  ok: boolean;
  errors: string[];
  warnings: string[];
}> {
  if (!content.blocks.length) {
    return {
      ok: false,
      errors: ["The email design has no blocks."],
      warnings: [],
    };
  }
  const errors: string[] = [];
  const warnings: string[] = [];
  try {
    if (footerContent) {
      await renderCampaignHtml(content, footerContent);
    } else {
      await renderEmailHtml(content);
    }
  } catch (cause) {
    errors.push(
      cause instanceof Error ? cause.message : "MJML rendering failed.",
    );
  }
  try {
    const issues = lintTemplate(content);
    for (const issue of issues) {
      if (issue.severity === "error") errors.push(issue.message);
      else if (issue.severity === "warning") warnings.push(issue.message);
    }
  } catch {
    // Non-fatal if linter encounters an unusual structure already accepted by MJML.
  }
  return { ok: errors.length === 0, errors, warnings };
}
