import type {
  Block,
  ColumnLayout,
  SectionBlock,
  TemplateContent,
} from "@templatical/types";

export const MIN_COLUMN_WIDTH_PCT = 15;
const MIN_VALID_COLUMN_WIDTH_PCT = 5;
const COLUMN_SNAP_TARGETS = [25, 33, 50, 67, 75] as const;
const COLUMN_SNAP_THRESHOLD_PCT = 1.5;

export type SectionBlockWithCustomWidths = SectionBlock & {
  fmColumnWidths?: number[];
};

export function getSectionColumnCount(columns: ColumnLayout): number {
  if (columns === "1") return 1;
  if (columns === "3") return 3;
  return 2;
}

export function getDefaultColumnWidths(columns: ColumnLayout): number[] {
  switch (columns) {
    case "2":
      return [50, 50];
    case "3":
      return [33.33, 33.33, 33.34];
    case "1-2":
      return [33.33, 66.67];
    case "2-1":
      return [66.67, 33.33];
    default:
      return [100];
  }
}

export function getValidCustomColumnWidths(
  block: SectionBlockWithCustomWidths,
): number[] | null {
  const expectedCount = getSectionColumnCount(block.columns);
  if (expectedCount < 2) return null;
  const widths = block.fmColumnWidths;
  if (!Array.isArray(widths) || widths.length !== expectedCount) return null;
  let sum = 0;
  for (const value of widths) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < MIN_VALID_COLUMN_WIDTH_PCT ||
      value > 100 - MIN_VALID_COLUMN_WIDTH_PCT
    ) {
      return null;
    }
    sum += value;
  }
  if (sum < 99 || sum > 101) return null;
  return widths;
}

export function getEffectiveColumnWidths(
  block: SectionBlockWithCustomWidths,
): number[] {
  return (
    getValidCustomColumnWidths(block) ?? getDefaultColumnWidths(block.columns)
  );
}

/**
 * Normalize a column-width list to integer percentages summing to 100 so drag
 * calculations never accumulate floating-point drift.
 */
export function normalizeWidthsForDrag(widths: readonly number[]): number[] {
  if (widths.length === 0) return [];
  const rounded = widths.map((value) => Math.round(value));
  const diff = 100 - rounded.reduce((total, value) => total + value, 0);
  if (diff !== 0) {
    const adjustIndex = Math.floor(rounded.length / 2);
    rounded[adjustIndex] += diff;
  }
  return rounded;
}

export function computeDraggedColumnWidths(input: {
  startWidths: readonly number[];
  dividerIndex: number;
  deltaPct: number;
  minPct?: number;
  snapThresholdPct?: number;
}): number[] {
  const widths = normalizeWidthsForDrag(input.startWidths);
  const { dividerIndex } = input;
  if (dividerIndex < 0 || dividerIndex >= widths.length - 1) return widths;

  const pairTotal = widths[dividerIndex] + widths[dividerIndex + 1];
  const minPct = Math.min(
    input.minPct ?? MIN_COLUMN_WIDTH_PCT,
    Math.floor(pairTotal / 2),
  );
  const maxPct = pairTotal - minPct;
  const snapThreshold = input.snapThresholdPct ?? COLUMN_SNAP_THRESHOLD_PCT;

  const rawLeft = widths[dividerIndex] + input.deltaPct;
  const clampedRaw = Math.max(minPct, Math.min(maxPct, rawLeft));

  const candidates = new Set<number>([
    ...COLUMN_SNAP_TARGETS,
    Math.round(pairTotal / 2),
  ]);
  let snapped: number | null = null;
  let bestDistance = snapThreshold + 1e-6;
  for (const target of candidates) {
    if (target < minPct || target > maxPct) continue;
    const distance = Math.abs(clampedRaw - target);
    if (distance <= bestDistance) {
      bestDistance = distance;
      snapped = target;
    }
  }

  const nextLeft = snapped ?? Math.round(clampedRaw);
  const next = [...widths];
  next[dividerIndex] = nextLeft;
  next[dividerIndex + 1] = pairTotal - nextLeft;
  return next;
}

export function formatColumnWidthPct(width: number): string {
  return `${Number(width.toFixed(2))}%`;
}

export function formatColumnWidthsLabel(widths: readonly number[]): string {
  return widths.map((value) => `${Math.round(value)}%`).join(" / ");
}

function isSameWidths(
  a: readonly number[] | undefined,
  b: readonly number[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

function matchesNativeDefault(
  columns: ColumnLayout,
  widths: readonly number[],
): boolean {
  const defaults = getDefaultColumnWidths(columns);
  return (
    widths.length === defaults.length &&
    widths.every((value, index) => value === defaults[index])
  );
}

export function findSectionBlock(
  blocks: readonly Block[],
  blockId: string,
): SectionBlockWithCustomWidths | null {
  for (const block of blocks) {
    if (block.id === blockId) {
      return block.type === "section"
        ? (block as SectionBlockWithCustomWidths)
        : null;
    }
    if (block.type === "wrapper") {
      const found = findSectionBlock(block.children, blockId);
      if (found) return found;
    }
  }
  return null;
}

function updateSectionColumnWidthsInBlocks(
  blocks: Block[],
  blockId: string,
  widths: number[] | undefined,
): { blocks: Block[]; changed: boolean } {
  let changed = false;
  const nextBlocks = blocks.map((block) => {
    if (block.id === blockId && block.type === "section") {
      const section = block as SectionBlockWithCustomWidths;
      const nextWidths =
        widths && !matchesNativeDefault(section.columns, widths)
          ? widths
          : undefined;
      if (isSameWidths(section.fmColumnWidths, nextWidths)) return block;
      changed = true;
      const updated: SectionBlockWithCustomWidths = { ...section };
      if (nextWidths === undefined) {
        delete updated.fmColumnWidths;
      } else {
        updated.fmColumnWidths = nextWidths;
      }
      return updated;
    }
    if (block.type === "wrapper") {
      const result = updateSectionColumnWidthsInBlocks(
        block.children,
        blockId,
        widths,
      );
      if (result.changed) {
        changed = true;
        return { ...block, children: result.blocks };
      }
    }
    return block;
  });
  return { blocks: changed ? nextBlocks : blocks, changed };
}

export function withUpdatedSectionColumnWidths(
  content: TemplateContent,
  blockId: string,
  widths: number[] | undefined,
): { content: TemplateContent; changed: boolean } {
  const result = updateSectionColumnWidthsInBlocks(
    content.blocks,
    blockId,
    widths,
  );
  if (!result.changed) return { content, changed: false };
  return {
    content: { ...content, blocks: result.blocks },
    changed: true,
  };
}
