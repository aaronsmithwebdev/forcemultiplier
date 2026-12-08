import type { TemplaticalEditor } from "@templatical/editor";
import { lintTemplate, type LintIssue } from "@templatical/quality";
import type { Block, ImageBlock, TemplateContent } from "@templatical/types";
import { EditorUndoStack, isTextInputTarget } from "../lib/editor-history";
import {
  computeDraggedColumnWidths,
  findSectionBlock,
  formatColumnWidthPct,
  formatColumnWidthsLabel,
  getDefaultColumnWidths,
  getEffectiveColumnWidths,
  getSectionColumnCount,
  getValidCustomColumnWidths,
  normalizeWidthsForDrag,
  withUpdatedSectionColumnWidths,
} from "../lib/column-widths";

export function issueMessagesByBlock(issues: LintIssue[]) {
  const messages = new Map<string, string[]>();
  for (const issue of issues) {
    if (!issue.blockId || issue.severity === "info") continue;
    const blockMessages = messages.get(issue.blockId) ?? [];
    blockMessages.push(issue.message);
    messages.set(issue.blockId, blockMessages);
  }
  return messages;
}

const SECTION_TAB_RAIL_CLASS = "fm-section-tab-rail";
const SECTION_TAB_CLASS = "fm-section-tab";
const COLUMN_RESIZER_CLASS = "fm-column-resizer";
const COLUMN_RESIZER_GRIP_CLASS = "fm-column-resizer-grip";
const COLUMN_RESIZER_BADGE_CLASS = "fm-column-resizer-badge";
const IMAGE_RESIZE_BOX_CLASS = "fm-image-resize-box";
const IMAGE_RESIZE_HANDLE_CLASS = "fm-image-resize-handle";
const IMAGE_RESIZE_BADGE_CLASS = "fm-image-resize-badge";
const HISTORY_CONTROLS_CLASS = "fm-history-controls";
const HISTORY_BUTTON_CLASS = "fm-history-btn";
const SAVED_INDICATOR_CLASS = "fm-saved-indicator";
const MIN_IMAGE_WIDTH = 20;
const FULL_WIDTH_SNAP_PX = 6;
const SECTION_ICON_SVG =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="M15 3v18"/></svg>';
const UNDO_ICON_SVG =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/></svg>';
const REDO_ICON_SVG =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"/></svg>';
const SAVED_CHECK_ICON_SVG =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

const SECTION_COLUMNS_OPTION_VALUES = ["1", "2", "3", "1-2", "2-1"];

function isSectionColumnsSelect(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLSelectElement)) return false;
  const values = Array.from(target.options, (option) => option.value);
  return (
    values.length === SECTION_COLUMNS_OPTION_VALUES.length &&
    SECTION_COLUMNS_OPTION_VALUES.every(
      (value, index) => values[index] === value,
    )
  );
}

export type ResizeCorner = "nw" | "ne" | "sw" | "se";

const RESIZE_CORNERS: readonly {
  corner: ResizeCorner;
  label: string;
}[] = [
  { corner: "nw", label: "Resize image from top-left corner" },
  { corner: "ne", label: "Resize image from top-right corner" },
  { corner: "sw", label: "Resize image from bottom-left corner" },
  { corner: "se", label: "Resize image from bottom-right corner" },
];

export function computeCornerResizeWidth(input: {
  startWidth: number;
  deltaX: number;
  corner: ResizeCorner;
  align: ImageBlock["align"];
  maxWidth: number;
  minWidth?: number;
  fullSnapPx?: number;
}): { width: number | "full"; previewPx: number } {
  const minWidth = input.minWidth ?? MIN_IMAGE_WIDTH;
  const fullSnapPx = input.fullSnapPx ?? FULL_WIDTH_SNAP_PX;
  const maxWidth = Math.max(1, Math.round(input.maxWidth));
  const floor = Math.min(minWidth, maxWidth);
  const horizontalSign =
    input.corner === "ne" || input.corner === "se" ? 1 : -1;
  const scale = input.align === "center" ? 2 : 1;
  const directionalDelta = input.deltaX * horizontalSign;
  const raw = Math.round(input.startWidth + directionalDelta * scale);

  if (
    raw >= maxWidth ||
    (directionalDelta >= 0 && raw >= maxWidth - fullSnapPx)
  ) {
    return { width: "full", previewPx: maxWidth };
  }
  const clamped = Math.max(floor, raw);
  return { width: clamped, previewPx: clamped };
}

export function findImageBlock(
  blocks: readonly Block[],
  blockId: string,
): ImageBlock | null {
  for (const block of blocks) {
    if (block.id === blockId) {
      return block.type === "image" ? block : null;
    }
    if (block.type === "section") {
      for (const column of block.children) {
        const found = findImageBlock(column, blockId);
        if (found) return found;
      }
    } else if (block.type === "wrapper") {
      const found = findImageBlock(block.children, blockId);
      if (found) return found;
    }
  }
  return null;
}

function updateImageInBlocks(
  blocks: Block[],
  blockId: string,
  patch: { width: number | "full"; height?: number },
): { blocks: Block[]; changed: boolean } {
  let changed = false;
  const nextBlocks = blocks.map((block) => {
    if (block.id === blockId && block.type === "image") {
      const nextHeight = patch.width === "full" ? undefined : patch.height;
      if (block.width === patch.width && block.height === nextHeight) {
        return block;
      }
      changed = true;
      const updated: ImageBlock = { ...block, width: patch.width };
      if (nextHeight === undefined) {
        delete updated.height;
      } else {
        updated.height = nextHeight;
      }
      return updated;
    }
    if (block.type === "section") {
      let sectionChanged = false;
      const nextChildren = block.children.map((column) => {
        const result = updateImageInBlocks(column, blockId, patch);
        if (result.changed) sectionChanged = true;
        return result.changed ? result.blocks : column;
      });
      if (sectionChanged) {
        changed = true;
        return { ...block, children: nextChildren };
      }
    } else if (block.type === "wrapper") {
      const result = updateImageInBlocks(block.children, blockId, patch);
      if (result.changed) {
        changed = true;
        return { ...block, children: result.blocks };
      }
    }
    return block;
  });
  return { blocks: changed ? nextBlocks : blocks, changed };
}

export function withUpdatedImageBlock(
  content: TemplateContent,
  blockId: string,
  patch: { width: number | "full"; height?: number },
): { content: TemplateContent; changed: boolean } {
  const result = updateImageInBlocks(content.blocks, blockId, patch);
  if (!result.changed) return { content, changed: false };
  return {
    content: { ...content, blocks: result.blocks },
    changed: true,
  };
}

const CUSTOM_EDITOR_CSS = `
.tpl-canvas-stage { width: fit-content !important; }
.tpl-text-content span[data-merge-tag] { cursor: pointer; }
img[data-social-icon] { filter: drop-shadow(0 0 1px rgba(15, 23, 42, 0.35)); }
.tpl-block[data-block-type="section"] > .${SECTION_TAB_RAIL_CLASS} {
  position: absolute;
  top: 0;
  bottom: 0;
  right: 100%;
  padding: 6px 8px 6px 0;
  z-index: 10;
  pointer-events: none;
}
.tpl-block[data-block-type="section"] > .${SECTION_TAB_RAIL_CLASS} > .${SECTION_TAB_CLASS} {
  position: sticky;
  top: 12px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--tpl-radius-sm, 6px);
  border: 1px solid var(--tpl-border, #e2e8f0);
  background: var(--tpl-chrome-bg-elevated, #ffffff);
  color: var(--tpl-chrome-text-muted, #64748b);
  box-shadow: var(--tpl-shadow-md, 0 4px 6px -1px rgba(0, 0, 0, 0.1));
  font-family: var(--tpl-font-family, inherit);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s ease, background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.tpl-block[data-block-type="section"] > .${SECTION_TAB_RAIL_CLASS} > .${SECTION_TAB_CLASS}::after {
  content: "";
  position: absolute;
  top: -4px;
  bottom: -4px;
  left: 100%;
  width: 10px;
}
.tpl-block[data-block-type="section"]:hover > .${SECTION_TAB_RAIL_CLASS} > .${SECTION_TAB_CLASS},
.tpl-block[data-block-type="section"].tpl-block--selected > .${SECTION_TAB_RAIL_CLASS} > .${SECTION_TAB_CLASS},
.tpl-block[data-block-type="section"]:has(.tpl-block--selected) > .${SECTION_TAB_RAIL_CLASS} > .${SECTION_TAB_CLASS},
.tpl-block[data-block-type="section"] > .${SECTION_TAB_RAIL_CLASS} > .${SECTION_TAB_CLASS}:focus-visible {
  opacity: 1;
  pointer-events: auto;
}
.tpl-block[data-block-type="section"] > .${SECTION_TAB_RAIL_CLASS} > .${SECTION_TAB_CLASS}:hover {
  background: var(--tpl-bg-hover, #f1f5f9);
  color: var(--tpl-chrome-text, #0f172a);
}
.tpl-block[data-block-type="section"] > .${SECTION_TAB_RAIL_CLASS} > .${SECTION_TAB_CLASS}:focus-visible {
  outline: none;
  box-shadow: var(--tpl-ring, 0 0 0 3px rgba(37, 98, 72, 0.25));
}
.tpl-block[data-block-type="section"].tpl-block--selected > .${SECTION_TAB_RAIL_CLASS} > .${SECTION_TAB_CLASS} {
  background: var(--tpl-primary, #256248);
  border-color: var(--tpl-primary, #256248);
  color: var(--tpl-on-primary, #ffffff);
}
.tpl-preview-mode .${SECTION_TAB_RAIL_CLASS} {
  display: none !important;
}
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS} {
  position: absolute;
  width: 14px;
  padding: 0;
  border: none;
  background: transparent;
  transform: translateX(-50%);
  cursor: col-resize;
  touch-action: none;
  z-index: 7;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s ease;
}
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS}[data-empty="true"] {
  display: none;
}
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS}::before {
  content: "";
  position: absolute;
  top: 4px;
  bottom: 4px;
  left: 50%;
  width: 2px;
  transform: translateX(-50%);
  border-radius: 9999px;
  background: color-mix(in srgb, var(--tpl-primary, #256248) 35%, transparent);
  transition: background-color 0.12s ease;
}
.tpl-block[data-block-type="section"]:hover > .${COLUMN_RESIZER_CLASS},
.tpl-block[data-block-type="section"].tpl-block--selected > .${COLUMN_RESIZER_CLASS},
.tpl-block[data-block-type="section"]:has(.tpl-block--selected) > .${COLUMN_RESIZER_CLASS},
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS}:focus-visible,
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS}[data-resizing="true"] {
  opacity: 1;
  pointer-events: auto;
}
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS}:hover::before,
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS}[data-resizing="true"]::before {
  background: var(--tpl-primary, #256248);
}
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS}:focus-visible {
  outline: none;
}
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS} > .${COLUMN_RESIZER_GRIP_CLASS} {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 6px;
  height: 28px;
  transform: translate(-50%, -50%);
  border-radius: 9999px;
  border: 1.5px solid var(--tpl-primary, #256248);
  background: var(--tpl-chrome-bg-elevated, #ffffff);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.2);
  transition: background-color 0.12s ease, transform 0.12s ease;
}
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS}:hover > .${COLUMN_RESIZER_GRIP_CLASS},
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS}[data-resizing="true"] > .${COLUMN_RESIZER_GRIP_CLASS} {
  background: var(--tpl-primary, #256248);
  transform: translate(-50%, -50%) scale(1.1);
}
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS}:focus-visible > .${COLUMN_RESIZER_GRIP_CLASS} {
  box-shadow: var(--tpl-ring, 0 0 0 3px rgba(37, 98, 72, 0.25));
}
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS} > .${COLUMN_RESIZER_BADGE_CLASS} {
  position: absolute;
  left: 50%;
  top: 6px;
  transform: translateX(-50%);
  padding: 2px 7px;
  border-radius: 9999px;
  background: rgba(15, 23, 42, 0.85);
  color: #ffffff;
  font-family: var(--tpl-font-family, inherit);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.1s ease;
}
.tpl-block[data-block-type="section"] > .${COLUMN_RESIZER_CLASS}[data-resizing="true"] > .${COLUMN_RESIZER_BADGE_CLASS} {
  opacity: 1;
}
.tpl-preview-mode .${COLUMN_RESIZER_CLASS},
.tpl-block[data-tpl-picked] .${COLUMN_RESIZER_CLASS} {
  display: none !important;
}
.${IMAGE_RESIZE_BOX_CLASS} {
  position: absolute;
  display: none;
  pointer-events: none;
  z-index: 6;
  box-sizing: border-box;
}
.tpl-block[data-block-type="image"].tpl-block--selected .${IMAGE_RESIZE_BOX_CLASS}:not([data-empty="true"]),
.${IMAGE_RESIZE_BOX_CLASS}[data-resizing="true"] {
  display: block;
}
.${IMAGE_RESIZE_BOX_CLASS}[data-resizing="true"] {
  outline: 1.5px solid var(--tpl-primary, #256248);
  outline-offset: -1px;
}
.${IMAGE_RESIZE_HANDLE_CLASS} {
  position: absolute;
  width: 12px;
  height: 12px;
  padding: 0;
  border-radius: 9999px;
  border: 2px solid var(--tpl-primary, #256248);
  background: var(--tpl-chrome-bg-elevated, #ffffff);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.25);
  pointer-events: auto;
  touch-action: none;
  box-sizing: border-box;
  transform: translate(-50%, -50%);
  transition: transform 0.1s ease, background-color 0.1s ease;
}
.${IMAGE_RESIZE_HANDLE_CLASS}::after {
  content: "";
  position: absolute;
  inset: -4px;
}
.${IMAGE_RESIZE_HANDLE_CLASS}[data-corner="nw"] {
  top: 0;
  left: 0;
  cursor: nwse-resize;
}
.${IMAGE_RESIZE_HANDLE_CLASS}[data-corner="ne"] {
  top: 0;
  left: 100%;
  cursor: nesw-resize;
}
.${IMAGE_RESIZE_HANDLE_CLASS}[data-corner="sw"] {
  top: 100%;
  left: 0;
  cursor: nesw-resize;
}
.${IMAGE_RESIZE_HANDLE_CLASS}[data-corner="se"] {
  top: 100%;
  left: 100%;
  cursor: nwse-resize;
}
.${IMAGE_RESIZE_HANDLE_CLASS}:hover,
.${IMAGE_RESIZE_BOX_CLASS}[data-resizing="true"] .${IMAGE_RESIZE_HANDLE_CLASS}[data-active="true"] {
  background: var(--tpl-primary, #256248);
  transform: translate(-50%, -50%) scale(1.15);
}
.${IMAGE_RESIZE_HANDLE_CLASS}:focus-visible {
  outline: none;
  box-shadow: var(--tpl-ring, 0 0 0 3px rgba(37, 98, 72, 0.25));
}
.${IMAGE_RESIZE_BADGE_CLASS} {
  position: absolute;
  left: 50%;
  top: calc(100% + 6px);
  transform: translateX(-50%);
  padding: 2px 7px;
  border-radius: 9999px;
  background: rgba(15, 23, 42, 0.85);
  color: #ffffff;
  font-family: var(--tpl-font-family, inherit);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.1s ease;
}
.${IMAGE_RESIZE_BOX_CLASS}[data-resizing="true"] .${IMAGE_RESIZE_BADGE_CLASS} {
  opacity: 1;
}
.tpl-preview-mode .${IMAGE_RESIZE_BOX_CLASS},
.tpl-block[data-tpl-picked] .${IMAGE_RESIZE_BOX_CLASS} {
  display: none !important;
}
.${HISTORY_CONTROLS_CLASS} {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--tpl-border, #e2e8f0);
  border-radius: var(--tpl-radius-sm, 6px);
  background: var(--tpl-bg, #ffffff);
  overflow: hidden;
  flex-shrink: 0;
}
.${HISTORY_BUTTON_CLASS} {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--tpl-text, #0f172a);
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease, opacity 0.12s ease;
}
.${HISTORY_BUTTON_CLASS} + .${HISTORY_BUTTON_CLASS} {
  border-left: 1px solid var(--tpl-border, #e2e8f0);
}
.${HISTORY_BUTTON_CLASS}:hover:not(:disabled) {
  background: var(--tpl-bg-hover, #f1f5f9);
}
.${HISTORY_BUTTON_CLASS}:focus-visible {
  outline: none;
  box-shadow: inset var(--tpl-ring, 0 0 0 2px rgba(37, 98, 72, 0.35));
}
.${HISTORY_BUTTON_CLASS}:disabled {
  color: var(--tpl-text-muted, #94a3b8);
  opacity: 0.45;
  cursor: not-allowed;
}
.tpl-preview-mode .${HISTORY_CONTROLS_CLASS} {
  display: none !important;
}
.${SAVED_INDICATOR_CLASS} {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  font-size: 0.75rem;
  line-height: 1rem;
  color: var(--tpl-success, #16a34a);
  opacity: 0.45;
  white-space: nowrap;
}
.tpl-header-right:has(> .tpl-status) > .${SAVED_INDICATOR_CLASS},
.tpl-header-right:has(> [data-testid="template-save"]:disabled) > .${SAVED_INDICATOR_CLASS} {
  display: none;
}
`;

export function syncSavedIndicator(
  root: ParentNode,
  hasShownSaved: boolean,
  doc = document,
) {
  const headerRight = root.querySelector<HTMLElement>(".tpl-header-right");
  if (!headerRight) return;
  const hasSave =
    headerRight.querySelector('[data-testid="template-save"]') !== null;
  const existing = headerRight.querySelector<HTMLElement>(
    `:scope > .${SAVED_INDICATOR_CLASS}`,
  );
  if (!hasSave || !hasShownSaved) {
    existing?.remove();
    return;
  }
  if (existing) return;
  const indicator = doc.createElement("div");
  indicator.className = SAVED_INDICATOR_CLASS;
  indicator.setAttribute("data-testid", "fm-save-status-saved");
  indicator.setAttribute("aria-live", "polite");
  indicator.innerHTML = `${SAVED_CHECK_ICON_SVG}<span>Saved</span>`;
  headerRight.insertBefore(indicator, headerRight.firstChild);
}

export function syncHistoryControls(
  root: ParentNode,
  state: {
    canUndo: boolean;
    canRedo: boolean;
    disabled?: boolean;
    isMac?: boolean;
  },
  doc = document,
) {
  const headerLeft = root.querySelector<HTMLElement>(".tpl-header-left");
  if (!headerLeft) return;
  let group = headerLeft.querySelector<HTMLElement>(
    `:scope > .${HISTORY_CONTROLS_CLASS}`,
  );
  if (!group) {
    group = doc.createElement("div");
    group.className = HISTORY_CONTROLS_CLASS;
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "Undo and redo");

    const isMac = state.isMac ?? false;
    const undoBtn = doc.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = HISTORY_BUTTON_CLASS;
    undoBtn.setAttribute("data-history-action", "undo");
    undoBtn.setAttribute("data-testid", "fm-undo-button");
    undoBtn.setAttribute("aria-label", "Undo");
    undoBtn.title = isMac ? "Undo (⌘Z)" : "Undo (Ctrl+Z)";
    undoBtn.innerHTML = UNDO_ICON_SVG;

    const redoBtn = doc.createElement("button");
    redoBtn.type = "button";
    redoBtn.className = HISTORY_BUTTON_CLASS;
    redoBtn.setAttribute("data-history-action", "redo");
    redoBtn.setAttribute("data-testid", "fm-redo-button");
    redoBtn.setAttribute("aria-label", "Redo");
    redoBtn.title = isMac ? "Redo (⇧⌘Z)" : "Redo (Ctrl+Y)";
    redoBtn.innerHTML = REDO_ICON_SVG;

    group.appendChild(undoBtn);
    group.appendChild(redoBtn);
    headerLeft.appendChild(group);
  }

  const undoBtn = group.querySelector<HTMLButtonElement>(
    '[data-history-action="undo"]',
  );
  const redoBtn = group.querySelector<HTMLButtonElement>(
    '[data-history-action="redo"]',
  );
  const undoDisabled = Boolean(state.disabled || !state.canUndo);
  const redoDisabled = Boolean(state.disabled || !state.canRedo);
  if (undoBtn && undoBtn.disabled !== undoDisabled)
    undoBtn.disabled = undoDisabled;
  if (redoBtn && redoBtn.disabled !== redoDisabled)
    redoBtn.disabled = redoDisabled;
}

export function syncSectionTabs(root: ParentNode, doc = document) {
  for (const section of root.querySelectorAll<HTMLElement>(
    '.tpl-block[data-block-type="section"]',
  )) {
    if (section.querySelector(`:scope > .${SECTION_TAB_RAIL_CLASS}`)) continue;
    const rail = doc.createElement("div");
    rail.className = SECTION_TAB_RAIL_CLASS;
    const button = doc.createElement("button");
    button.type = "button";
    button.className = SECTION_TAB_CLASS;
    button.title = "Select section";
    button.setAttribute("aria-label", "Select section");
    button.innerHTML = `${SECTION_ICON_SVG}<span>Section</span>`;
    rail.appendChild(button);
    section.appendChild(rail);
  }
}

function findSectionColumnRow(section: HTMLElement): {
  row: HTMLElement;
  cols: HTMLElement[];
} | null {
  for (const candidate of section.querySelectorAll<HTMLElement>(
    ".tpl\\:flex.tpl\\:gap-0",
  )) {
    if (candidate.closest(".tpl-block") !== section) continue;
    const children = Array.from(candidate.children) as HTMLElement[];
    if (children.length >= 2) {
      return { row: candidate, cols: children };
    }
    return null;
  }
  return null;
}

function positionColumnResizer(
  resizer: HTMLElement,
  section: HTMLElement,
  row: HTMLElement,
  leftCol: HTMLElement,
  rightCol: HTMLElement,
) {
  const stacked = row.classList.contains("tpl:flex-col");
  const sectionRect = section.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const leftRect = leftCol.getBoundingClientRect();
  const rightRect = rightCol.getBoundingClientRect();
  if (stacked || rowRect.width <= 0 || rowRect.height <= 0) {
    if (resizer.getAttribute("data-empty") !== "true") {
      resizer.setAttribute("data-empty", "true");
    }
    return;
  }
  if (resizer.getAttribute("data-empty") !== null) {
    resizer.removeAttribute("data-empty");
  }
  const isRtl = leftRect.left > rightRect.left;
  const seamX = isRtl ? leftRect.left : leftRect.right;
  const left = `${Math.round((seamX - sectionRect.left) * 10) / 10}px`;
  const top = `${Math.round((rowRect.top - sectionRect.top) * 10) / 10}px`;
  const height = `${Math.round(rowRect.height * 10) / 10}px`;
  if (resizer.style.left !== left) resizer.style.left = left;
  if (resizer.style.top !== top) resizer.style.top = top;
  if (resizer.style.height !== height) resizer.style.height = height;
}

export function syncSectionColumnResizers(
  root: ParentNode,
  blocks: readonly Block[],
  doc = document,
  onObservedTarget?: (element: HTMLElement) => void,
) {
  for (const section of root.querySelectorAll<HTMLElement>(
    '.tpl-block[data-block-type="section"]',
  )) {
    const blockId = section.getAttribute("data-block-id") ?? "";
    const sectionBlock = blockId ? findSectionBlock(blocks, blockId) : null;
    const columnCount = sectionBlock
      ? getSectionColumnCount(sectionBlock.columns)
      : 0;
    const found = columnCount >= 2 ? findSectionColumnRow(section) : null;
    const validRow = found && found.cols.length === columnCount ? found : null;
    const existingResizers = Array.from(
      section.querySelectorAll<HTMLButtonElement>(
        `:scope > .${COLUMN_RESIZER_CLASS}`,
      ),
    );

    if (!validRow || !sectionBlock) {
      for (const resizer of existingResizers) resizer.remove();
      continue;
    }

    const stacked = validRow.row.classList.contains("tpl:flex-col");
    const customWidths = getValidCustomColumnWidths(sectionBlock);
    const defaultWidths = getDefaultColumnWidths(sectionBlock.columns);
    for (let index = 0; index < validRow.cols.length; index++) {
      const col = validRow.cols[index];
      if (customWidths && !stacked) {
        const widthCss = formatColumnWidthPct(customWidths[index]);
        if (col.style.width !== widthCss) col.style.width = widthCss;
        if (col.getAttribute("data-fm-custom-width") !== "true") {
          col.setAttribute("data-fm-custom-width", "true");
        }
      } else if (col.getAttribute("data-fm-custom-width") === "true") {
        const restored = stacked
          ? "100%"
          : formatColumnWidthPct(defaultWidths[index] ?? 100);
        if (col.style.width !== restored) col.style.width = restored;
        col.removeAttribute("data-fm-custom-width");
      }
      onObservedTarget?.(col);
    }
    onObservedTarget?.(validRow.row);

    const dividerCount = columnCount - 1;
    const byIndex = new Map<number, HTMLButtonElement>();
    for (const resizer of existingResizers) {
      const index = Number(resizer.getAttribute("data-divider-index"));
      if (
        Number.isInteger(index) &&
        index >= 0 &&
        index < dividerCount &&
        !byIndex.has(index)
      ) {
        byIndex.set(index, resizer);
      } else {
        resizer.remove();
      }
    }

    for (let index = 0; index < dividerCount; index++) {
      let resizer = byIndex.get(index);
      if (!resizer) {
        resizer = doc.createElement("button");
        resizer.type = "button";
        resizer.className = COLUMN_RESIZER_CLASS;
        resizer.title = "Drag to resize columns";
        resizer.setAttribute("data-divider-index", String(index));
        resizer.setAttribute(
          "aria-label",
          `Drag to resize columns ${index + 1} and ${index + 2}`,
        );
        resizer.tabIndex = -1;
        const grip = doc.createElement("span");
        grip.className = COLUMN_RESIZER_GRIP_CLASS;
        grip.setAttribute("aria-hidden", "true");
        const badge = doc.createElement("span");
        badge.className = COLUMN_RESIZER_BADGE_CLASS;
        badge.setAttribute("aria-hidden", "true");
        resizer.appendChild(grip);
        resizer.appendChild(badge);
        section.appendChild(resizer);
      }
      if (resizer.getAttribute("data-resizing") !== "true") {
        positionColumnResizer(
          resizer,
          section,
          validRow.row,
          validRow.cols[index],
          validRow.cols[index + 1],
        );
      }
    }
  }
}

function positionImageResizeBox(
  box: HTMLElement,
  zone: HTMLElement,
  img: HTMLElement,
) {
  const zoneRect = zone.getBoundingClientRect();
  const imgRect = img.getBoundingClientRect();
  if (imgRect.width <= 0 || imgRect.height <= 0) {
    if (box.getAttribute("data-empty") !== "true") {
      box.setAttribute("data-empty", "true");
    }
    return;
  }
  if (box.getAttribute("data-empty") !== null) {
    box.removeAttribute("data-empty");
  }
  const left = `${Math.round((imgRect.left - zoneRect.left) * 10) / 10}px`;
  const top = `${Math.round((imgRect.top - zoneRect.top) * 10) / 10}px`;
  const width = `${Math.round(imgRect.width * 10) / 10}px`;
  const height = `${Math.round(imgRect.height * 10) / 10}px`;
  if (box.style.left !== left) box.style.left = left;
  if (box.style.top !== top) box.style.top = top;
  if (box.style.width !== width) box.style.width = width;
  if (box.style.height !== height) box.style.height = height;
}

export function syncImageResizeHandles(
  root: ParentNode,
  doc = document,
  onObservedTarget?: (element: HTMLElement) => void,
) {
  for (const block of root.querySelectorAll<HTMLElement>(
    '.tpl-block[data-block-type="image"]',
  )) {
    const zone = block.querySelector<HTMLElement>(
      '[data-testid="image-drop-zone"]',
    );
    if (!zone) continue;
    const img = zone.querySelector<HTMLElement>(
      ":scope > img, :scope > a > img",
    );
    let box = zone.querySelector<HTMLElement>(
      `:scope > .${IMAGE_RESIZE_BOX_CLASS}`,
    );
    if (!img) {
      box?.remove();
      continue;
    }
    if (!box) {
      box = doc.createElement("div");
      box.className = IMAGE_RESIZE_BOX_CLASS;
      for (const { corner, label } of RESIZE_CORNERS) {
        const handle = doc.createElement("button");
        handle.type = "button";
        handle.className = IMAGE_RESIZE_HANDLE_CLASS;
        handle.setAttribute("data-corner", corner);
        handle.setAttribute("aria-label", label);
        handle.tabIndex = -1;
        box.appendChild(handle);
      }
      const badge = doc.createElement("span");
      badge.className = IMAGE_RESIZE_BADGE_CLASS;
      badge.setAttribute("aria-hidden", "true");
      box.appendChild(badge);
      zone.appendChild(box);
    }
    onObservedTarget?.(zone);
    onObservedTarget?.(img);
    if (box.getAttribute("data-resizing") !== "true") {
      positionImageResizeBox(box, zone, img);
    }
  }
}

export const AUTO_SAVE_DEBOUNCE_MS = 2000;

export type SaveSerializer<TArgs extends unknown[], TResult> = {
  save: (...args: TArgs) => Promise<TResult>;
  isBusy: () => boolean;
  flush: (editor: TemplaticalEditor | null) => Promise<void>;
};

export function createSaveSerializer<TArgs extends unknown[], TResult>(
  saveFn: (...args: TArgs) => Promise<TResult>,
): SaveSerializer<TArgs, TResult> {
  let inFlight: Promise<unknown> | null = null;
  return {
    save(...args: TArgs): Promise<TResult> {
      const previous = inFlight;
      const run = (
        previous ? previous.catch(() => {}) : Promise.resolve()
      ).then(() => saveFn(...args));
      inFlight = run;
      return run.finally(() => {
        if (inFlight === run) inFlight = null;
      });
    },
    isBusy() {
      return inFlight !== null;
    },
    async flush(editor: TemplaticalEditor | null) {
      if (inFlight) {
        await inFlight;
      }
      if (editor?.isDirty()) {
        await editor.save();
      }
    },
  };
}

export type CustomizeTemplaticalOptions = {
  history?: EditorUndoStack<TemplateContent>;
  onContentRestored?: (content: TemplateContent) => void;
};

export function customizeTemplaticalEditor(
  container: HTMLElement,
  editor: TemplaticalEditor,
  options?: CustomizeTemplaticalOptions,
) {
  // shortcut: Depends on Templatical's badge/section/image/header markup; use its API when it exposes issue text, parent-section selection, undo/redo controls, and updateBlock().
  const root = container.shadowRoot ?? container;
  // Templatical adds 96px of stage background on each side of the email.
  // ponytail: Uses SDK markup + host-managed undo stack until Templatical exposes canvas-stage width, header undo/redo buttons, and updateBlock().
  const style = document.createElement("style");
  style.textContent = CUSTOM_EDITOR_CSS;
  root.appendChild(style);
  const history = options?.history ?? new EditorUndoStack<TemplateContent>();
  const isMac =
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let historyTimer: ReturnType<typeof setTimeout> | undefined;
  let nativeUndoTimer: ReturnType<typeof setTimeout> | undefined;
  let isApplyingHistory = false;
  let hasShownSaved = false;
  let nativeUndoPending = false;
  let pendingCoalesceKey: string | null = null;
  let activeDragCleanup: (() => void) | null = null;
  let clearSuppressedClick: (() => void) | null = null;

  history.seedIfEmpty(editor.getContent());

  function isVersionPreviewing() {
    return (
      root.querySelector('[data-testid="version-preview-banner"]') !== null
    );
  }

  function hasOpenModal() {
    return (
      document.querySelector('[role="dialog"][aria-modal="true"]') !== null ||
      root.querySelector('[role="dialog"][aria-modal="true"]') !== null
    );
  }

  function getActiveCoalesceKey(): string | null {
    const active = (
      root instanceof ShadowRoot ? root.activeElement : document.activeElement
    ) as HTMLElement | null;
    if (!active) return null;
    if (active.isContentEditable) {
      const block = active.closest<HTMLElement>(".tpl-block[data-block-id]");
      return `text:${block?.dataset.blockId ?? "editable"}`;
    }
    if (active.tagName === "TEXTAREA") return "input:textarea";
    if (active.tagName === "INPUT") {
      const type = (active as HTMLInputElement).type?.toLowerCase() || "text";
      return `input:${type}:${active.getAttribute("aria-label") ?? active.id ?? ""}`;
    }
    return null;
  }

  function refreshSavedIndicator() {
    if (root.querySelector('[data-testid="save-status-saved"]') !== null) {
      hasShownSaved = true;
    }
    syncSavedIndicator(root, hasShownSaved, document);
  }

  function renderHistoryControls() {
    syncHistoryControls(
      root,
      {
        canUndo: history.canUndo,
        canRedo: history.canRedo,
        disabled: isVersionPreviewing(),
        isMac,
      },
      document,
    );
  }

  function captureSnapshot(coalesceKey?: string | null) {
    if (isApplyingHistory || activeDragCleanup || isVersionPreviewing()) {
      renderHistoryControls();
      return;
    }
    const content = editor.getContent();
    const useNativeUndo = nativeUndoPending;
    if (useNativeUndo) {
      nativeUndoPending = false;
      clearTimeout(nativeUndoTimer);
      nativeUndoTimer = undefined;
    }
    history.record(content, {
      coalesceKey: useNativeUndo ? null : (coalesceKey ?? null),
      nativeUndo: useNativeUndo,
    });
    renderHistoryControls();
  }

  function scheduleHistoryCapture(coalesceKey?: string | null, delay = 50) {
    if (isApplyingHistory || activeDragCleanup || isVersionPreviewing()) return;
    if (coalesceKey !== undefined) {
      pendingCoalesceKey = coalesceKey;
    }
    clearTimeout(historyTimer);
    historyTimer = setTimeout(() => {
      historyTimer = undefined;
      const key = pendingCoalesceKey;
      pendingCoalesceKey = null;
      captureSnapshot(key);
    }, delay);
  }

  function flushHistoryCapture() {
    clearTimeout(historyTimer);
    historyTimer = undefined;
    const key = pendingCoalesceKey;
    pendingCoalesceKey = null;
    captureSnapshot(key);
  }

  function applyHistoryAction(action: "undo" | "redo") {
    if (activeDragCleanup || isVersionPreviewing()) return;
    flushHistoryCapture();
    const target = action === "undo" ? history.undo() : history.redo();
    if (!target) {
      renderHistoryControls();
      return;
    }
    isApplyingHistory = true;
    try {
      editor.setContent(target);
      const synced = editor.getContent();
      history.syncCurrent(synced);
      options?.onContentRestored?.(synced);
    } finally {
      isApplyingHistory = false;
    }
    renderHistoryControls();
    const syncAfterHistory = () => {
      syncSectionTabs(root);
      syncSectionColumnResizers(
        root,
        editor.getContent().blocks,
        document,
        observeResizeTarget,
      );
      syncImageResizeHandles(root, document, observeResizeTarget);
      renderHistoryControls();
    };
    void Promise.resolve().then(syncAfterHistory);
    requestAnimationFrame(syncAfterHistory);
  }

  function onDocumentKeyDown(event: KeyboardEvent) {
    if (!container.isConnected || activeDragCleanup || hasOpenModal()) return;
    const modifier = event.metaKey || event.ctrlKey;
    if (!modifier || event.altKey) return;
    const key = event.key.toLowerCase();
    const isUndoKey = key === "z" && !event.shiftKey;
    const isRedoKey =
      (key === "z" && event.shiftKey) || (key === "y" && !event.shiftKey);
    if (!isUndoKey && !isRedoKey) return;

    if (isVersionPreviewing()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }

    if (isTextInputTarget(event)) {
      if (isUndoKey) {
        nativeUndoPending = true;
        clearTimeout(nativeUndoTimer);
        nativeUndoTimer = setTimeout(() => {
          nativeUndoPending = false;
          nativeUndoTimer = undefined;
        }, 300);
      }
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();
    applyHistoryAction(isUndoKey ? "undo" : "redo");
  }

  const observedElements = new WeakSet<Element>();
  const resizeObserver =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          if (!activeDragCleanup) {
            syncImageResizeHandles(root, document, observeResizeTarget);
            syncSectionColumnResizers(
              root,
              editor.getContent().blocks,
              document,
              observeResizeTarget,
            );
          }
        })
      : null;

  function observeResizeTarget(element: HTMLElement) {
    if (!resizeObserver || observedElements.has(element)) return;
    observedElements.add(element);
    resizeObserver.observe(element);
  }

  function update() {
    const content = editor.getContent();
    syncSectionTabs(root);
    refreshSavedIndicator();
    renderHistoryControls();
    if (!activeDragCleanup) {
      syncSectionColumnResizers(
        root,
        content.blocks,
        document,
        observeResizeTarget,
      );
      syncImageResizeHandles(root, document, observeResizeTarget);
    }
    const messages = issueMessagesByBlock(lintTemplate(content));
    for (const block of root.querySelectorAll<HTMLElement>(
      ".tpl-block[data-block-id]",
    )) {
      const badge = block.querySelector<HTMLElement>(
        ':scope > span[role="img"][title]',
      );
      const blockMessages = messages.get(block.dataset.blockId ?? "");
      if (!badge || !blockMessages?.length) continue;
      const tooltip = blockMessages.join("\n");
      if (badge.title !== tooltip) badge.title = tooltip;
      if (badge.getAttribute("aria-label") !== tooltip)
        badge.setAttribute("aria-label", tooltip);
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(update, 100);
  }

  function onMouseOver(event: Event) {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('.tpl-block[data-block-type="section"]')) {
      syncSectionTabs(root);
      if (!activeDragCleanup) {
        syncSectionColumnResizers(
          root,
          editor.getContent().blocks,
          document,
          observeResizeTarget,
        );
      }
    }
    if (event.target.closest('.tpl-block[data-block-type="image"]'))
      syncImageResizeHandles(root, document, observeResizeTarget);
    if (event.target.closest('.tpl-block > span[role="img"][title]')) update();
  }

  function onImageLoad(event: Event) {
    if (
      event.target instanceof HTMLImageElement &&
      event.target.closest('.tpl-block[data-block-type="image"]')
    ) {
      syncImageResizeHandles(root, document, observeResizeTarget);
    }
  }

  function onRootClick(event: Event) {
    if (event.target instanceof Element) {
      const historyBtn = event.target.closest<HTMLButtonElement>(
        `.${HISTORY_BUTTON_CLASS}[data-history-action]`,
      );
      if (historyBtn) {
        event.preventDefault();
        event.stopPropagation();
        const action = historyBtn.dataset.historyAction;
        if (action === "undo" || action === "redo") {
          applyHistoryAction(action);
        }
        return;
      }
    }
    if (!activeDragCleanup) {
      requestAnimationFrame(() => {
        syncImageResizeHandles(root, document, observeResizeTarget);
        syncSectionColumnResizers(
          root,
          editor.getContent().blocks,
          document,
          observeResizeTarget,
        );
      });
    }
  }

  function onRootInput() {
    scheduleHistoryCapture(getActiveCoalesceKey() ?? "input:control", 60);
  }

  function onRootPointerUp() {
    if (!activeDragCleanup) {
      scheduleHistoryCapture(null, 40);
    }
  }

  function onRootKeyUp(event: Event) {
    if (!(event instanceof KeyboardEvent)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    scheduleHistoryCapture(getActiveCoalesceKey(), 60);
  }

  function onRootFocusOut() {
    scheduleHistoryCapture(null, 40);
  }

  function swallowNextClick() {
    clearSuppressedClick?.();
    const onClickCapture = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      clearSuppressedClick?.();
    };
    const timeout = setTimeout(() => clearSuppressedClick?.(), 0);
    clearSuppressedClick = () => {
      window.removeEventListener("click", onClickCapture, true);
      clearTimeout(timeout);
      clearSuppressedClick = null;
    };
    window.addEventListener("click", onClickCapture, true);
  }

  function startColumnResize(event: PointerEvent, resizer: HTMLElement) {
    const section = resizer.closest<HTMLElement>(
      '.tpl-block[data-block-type="section"][data-block-id]',
    );
    const blockId = section?.dataset.blockId;
    const dividerIndex = Number(resizer.dataset.dividerIndex);
    if (!section || !blockId || !Number.isInteger(dividerIndex)) return;

    const sectionBlock = findSectionBlock(editor.getContent().blocks, blockId);
    const columnCount = sectionBlock
      ? getSectionColumnCount(sectionBlock.columns)
      : 0;
    if (
      !sectionBlock ||
      columnCount < 2 ||
      dividerIndex < 0 ||
      dividerIndex >= columnCount - 1
    ) {
      return;
    }
    const found = findSectionColumnRow(section);
    if (
      !found ||
      found.cols.length !== columnCount ||
      found.row.classList.contains("tpl:flex-col")
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    activeDragCleanup?.();

    const { row, cols } = found;
    const leftCol = cols[dividerIndex];
    const rightCol = cols[dividerIndex + 1];
    const rowRect = row.getBoundingClientRect();
    const leftRect = leftCol.getBoundingClientRect();
    const rightRect = rightCol.getBoundingClientRect();
    if (rowRect.width <= 0) return;
    const isRtl = leftRect.left > rightRect.left;

    const startWidths = normalizeWidthsForDrag(
      getEffectiveColumnWidths(sectionBlock),
    );
    const startClientX = event.clientX;
    const originalLeftWidth = leftCol.style.width;
    const originalRightWidth = rightCol.style.width;
    const originalBodyCursor = document.body.style.cursor;
    const originalBodyUserSelect = document.body.style.userSelect;
    const badge = resizer.querySelector<HTMLElement>(
      `.${COLUMN_RESIZER_BADGE_CLASS}`,
    );

    let hasMoved = false;
    let latestWidths = startWidths;

    resizer.setAttribute("data-resizing", "true");
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    if (badge) badge.textContent = formatColumnWidthsLabel(startWidths);

    try {
      resizer.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic PointerEvents in tests do not have an active pointer id.
    }

    const syncAll = () => {
      syncSectionColumnResizers(
        root,
        editor.getContent().blocks,
        document,
        observeResizeTarget,
      );
      syncImageResizeHandles(root, document, observeResizeTarget);
    };

    const cleanup = (commit: boolean) => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      activeDragCleanup = null;
      resizer.removeAttribute("data-resizing");
      document.body.style.cursor = originalBodyCursor;
      document.body.style.userSelect = originalBodyUserSelect;
      try {
        if (resizer.hasPointerCapture(event.pointerId)) {
          resizer.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore if capture was already released.
      }

      if (commit && hasMoved) {
        const updated = withUpdatedSectionColumnWidths(
          editor.getContent(),
          blockId,
          latestWidths,
        );
        if (updated.changed) {
          editor.setContent(updated.content);
          captureSnapshot(null);
        }
      } else {
        leftCol.style.width = originalLeftWidth;
        rightCol.style.width = originalRightWidth;
      }
      if (hasMoved) {
        swallowNextClick();
      }
      // Re-apply right after Vue's microtask flush (before paint) and after layout.
      void Promise.resolve().then(syncAll);
      requestAnimationFrame(syncAll);
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (!hasMoved && Math.abs(moveEvent.clientX - startClientX) < 2) return;
      hasMoved = true;

      const deltaPx = isRtl
        ? startClientX - moveEvent.clientX
        : moveEvent.clientX - startClientX;
      const deltaPct = (deltaPx / rowRect.width) * 100;
      const nextWidths = computeDraggedColumnWidths({
        startWidths,
        dividerIndex,
        deltaPct,
      });
      latestWidths = nextWidths;

      leftCol.style.width = formatColumnWidthPct(nextWidths[dividerIndex]);
      rightCol.style.width = formatColumnWidthPct(nextWidths[dividerIndex + 1]);
      positionColumnResizer(resizer, section, row, leftCol, rightCol);
      if (badge) badge.textContent = formatColumnWidthsLabel(nextWidths);
    };

    const onPointerUp = () => cleanup(true);
    const onPointerCancel = () => cleanup(false);
    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        cleanup(false);
      }
    };

    activeDragCleanup = () => cleanup(false);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown, true);
  }

  function onSidebarChange(event: Event) {
    if (!isSectionColumnsSelect(event.target)) {
      scheduleHistoryCapture(null, 40);
      return;
    }
    const selectedSection = root.querySelector<HTMLElement>(
      '.tpl-block[data-block-type="section"].tpl-block--selected[data-block-id]',
    );
    const blockId = selectedSection?.dataset.blockId;
    if (!blockId) return;
    // Wait for Templatical's own select change handler to update section.columns first.
    void Promise.resolve().then(() => {
      const updated = withUpdatedSectionColumnWidths(
        editor.getContent(),
        blockId,
        undefined,
      );
      if (updated.changed) {
        editor.setContent(updated.content);
      }
      captureSnapshot(null);
      syncSectionColumnResizers(
        root,
        editor.getContent().blocks,
        document,
        observeResizeTarget,
      );
      syncImageResizeHandles(root, document, observeResizeTarget);
    });
  }

  function onPointerDown(event: Event) {
    if (!(event instanceof PointerEvent) || event.button !== 0) return;
    if (!(event.target instanceof Element)) return;
    const columnResizer = event.target.closest<HTMLElement>(
      `.${COLUMN_RESIZER_CLASS}`,
    );
    if (columnResizer) {
      startColumnResize(event, columnResizer);
      return;
    }
    const handle = event.target.closest<HTMLElement>(
      `.${IMAGE_RESIZE_HANDLE_CLASS}`,
    );
    if (!handle) return;
    const corner = handle.dataset.corner as ResizeCorner | undefined;
    if (!corner) return;
    const box = handle.closest<HTMLElement>(`.${IMAGE_RESIZE_BOX_CLASS}`);
    const zone = handle.closest<HTMLElement>('[data-testid="image-drop-zone"]');
    const blockEl = handle.closest<HTMLElement>(
      '.tpl-block[data-block-type="image"][data-block-id]',
    );
    const blockId = blockEl?.dataset.blockId;
    const img = zone?.querySelector<HTMLElement>(
      ":scope > img, :scope > a > img",
    );
    if (!box || !zone || !blockEl || !blockId || !img) return;

    const imageBlock = findImageBlock(editor.getContent().blocks, blockId);
    if (!imageBlock) return;

    event.preventDefault();
    event.stopPropagation();
    activeDragCleanup?.();

    const zoneRect = zone.getBoundingClientRect();
    const imgRect = img.getBoundingClientRect();
    const computed = getComputedStyle(img);
    const borderX =
      (parseFloat(computed.borderLeftWidth) || 0) +
      (parseFloat(computed.borderRightWidth) || 0);
    const startWidth = Math.max(
      MIN_IMAGE_WIDTH,
      Math.round(imgRect.width - borderX),
    );
    const maxWidth = Math.max(
      MIN_IMAGE_WIDTH,
      Math.round(zoneRect.width - borderX),
    );
    const startBlockHeight =
      typeof imageBlock.height === "number" &&
      Number.isFinite(imageBlock.height) &&
      imageBlock.height > 0
        ? imageBlock.height
        : undefined;
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const originalStyleWidth = img.style.width;
    const originalStyleHeight = img.style.height;
    const originalBodyCursor = document.body.style.cursor;
    const originalBodyUserSelect = document.body.style.userSelect;
    const badge = box.querySelector<HTMLElement>(
      `.${IMAGE_RESIZE_BADGE_CLASS}`,
    );

    let hasMoved = false;
    let latestPatch: { width: number | "full"; height?: number } | null = null;

    box.setAttribute("data-resizing", "true");
    handle.setAttribute("data-active", "true");
    document.body.style.cursor =
      corner === "nw" || corner === "se" ? "nwse-resize" : "nesw-resize";
    document.body.style.userSelect = "none";
    if (badge) {
      badge.textContent =
        imageBlock.width === "full" ? "Full width" : `${startWidth}px`;
    }

    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic PointerEvents in tests do not have an active pointer id.
    }

    const cleanup = (commit: boolean) => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      activeDragCleanup = null;
      box.removeAttribute("data-resizing");
      handle.removeAttribute("data-active");
      document.body.style.cursor = originalBodyCursor;
      document.body.style.userSelect = originalBodyUserSelect;
      try {
        if (handle.hasPointerCapture(event.pointerId)) {
          handle.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore if capture was already released.
      }
      // Restore inline style before handing off to Vue so its style cache stays in sync.
      img.style.width = originalStyleWidth;
      img.style.height = originalStyleHeight;

      if (commit && hasMoved && latestPatch) {
        const updated = withUpdatedImageBlock(
          editor.getContent(),
          blockId,
          latestPatch,
        );
        if (updated.changed) {
          editor.setContent(updated.content);
          captureSnapshot(null);
        }
      }
      if (hasMoved) {
        swallowNextClick();
      }
      requestAnimationFrame(() =>
        syncImageResizeHandles(root, document, observeResizeTarget),
      );
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      const deltaX = moveEvent.clientX - startClientX;
      const deltaY = moveEvent.clientY - startClientY;
      if (!hasMoved && Math.abs(deltaX) < 2 && Math.abs(deltaY) < 2) return;
      hasMoved = true;

      const { width, previewPx } = computeCornerResizeWidth({
        startWidth,
        deltaX,
        corner,
        align: imageBlock.align,
        maxWidth,
      });
      const nextHeight =
        width === "full" || startBlockHeight === undefined
          ? undefined
          : Math.max(
              MIN_IMAGE_WIDTH,
              Math.round(startBlockHeight * (previewPx / startWidth)),
            );
      latestPatch = { width, height: nextHeight };

      img.style.width =
        width === "full"
          ? borderX > 0
            ? `calc(100% - ${borderX}px)`
            : "100%"
          : `${previewPx}px`;
      if (startBlockHeight !== undefined) {
        img.style.height = nextHeight !== undefined ? `${nextHeight}px` : "";
      }
      positionImageResizeBox(box, zone, img);
      if (badge) {
        badge.textContent = width === "full" ? "Full width" : `${previewPx}px`;
      }
    };

    const onPointerUp = () => cleanup(true);
    const onPointerCancel = () => cleanup(false);
    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        cleanup(false);
      }
    };

    activeDragCleanup = () => cleanup(false);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown, true);
  }

  const observer = new MutationObserver((records) => {
    const onlyOverlay = records.every(
      (record) =>
        record.target instanceof Element &&
        (record.target.closest(`.${IMAGE_RESIZE_BOX_CLASS}`) !== null ||
          record.target.closest(`.${COLUMN_RESIZER_CLASS}`) !== null ||
          record.target.closest(`.${HISTORY_CONTROLS_CLASS}`) !== null ||
          record.target.closest(`.${SAVED_INDICATOR_CLASS}`) !== null ||
          record.target.closest(`.${SECTION_TAB_RAIL_CLASS}`) !== null),
    );
    if (onlyOverlay) return;
    // Re-apply custom section widths synchronously (before paint) whenever Vue re-renders a section.
    if (!activeDragCleanup) {
      syncSectionColumnResizers(
        root,
        editor.getContent().blocks,
        document,
        observeResizeTarget,
      );
    }
    if (!isApplyingHistory) {
      scheduleHistoryCapture(getActiveCoalesceKey(), 60);
    }
    refreshSavedIndicator();
    renderHistoryControls();
    schedule();
  });
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["title", "class", "style"],
  });
  root.addEventListener("mouseover", onMouseOver);
  root.addEventListener("pointerdown", onPointerDown);
  root.addEventListener("pointerup", onRootPointerUp);
  root.addEventListener("click", onRootClick);
  root.addEventListener("input", onRootInput);
  root.addEventListener("change", onSidebarChange);
  root.addEventListener("keyup", onRootKeyUp);
  root.addEventListener("focusout", onRootFocusOut);
  root.addEventListener("load", onImageLoad, true);
  document.addEventListener("keydown", onDocumentKeyDown, true);
  refreshSavedIndicator();
  renderHistoryControls();
  schedule();

  return () => {
    activeDragCleanup?.();
    clearSuppressedClick?.();
    resizeObserver?.disconnect();
    observer.disconnect();
    style.remove();
    for (const rail of root.querySelectorAll(`.${SECTION_TAB_RAIL_CLASS}`))
      rail.remove();
    for (const resizer of root.querySelectorAll(`.${COLUMN_RESIZER_CLASS}`))
      resizer.remove();
    for (const controls of root.querySelectorAll(`.${HISTORY_CONTROLS_CLASS}`))
      controls.remove();
    for (const indicator of root.querySelectorAll(`.${SAVED_INDICATOR_CLASS}`))
      indicator.remove();
    for (const col of root.querySelectorAll<HTMLElement>(
      '[data-fm-custom-width="true"]',
    )) {
      col.removeAttribute("data-fm-custom-width");
    }
    for (const box of root.querySelectorAll(`.${IMAGE_RESIZE_BOX_CLASS}`))
      box.remove();
    root.removeEventListener("mouseover", onMouseOver);
    root.removeEventListener("pointerdown", onPointerDown);
    root.removeEventListener("pointerup", onRootPointerUp);
    root.removeEventListener("click", onRootClick);
    root.removeEventListener("input", onRootInput);
    root.removeEventListener("change", onSidebarChange);
    root.removeEventListener("keyup", onRootKeyUp);
    root.removeEventListener("focusout", onRootFocusOut);
    root.removeEventListener("load", onImageLoad, true);
    document.removeEventListener("keydown", onDocumentKeyDown, true);
    clearTimeout(timer);
    clearTimeout(historyTimer);
    clearTimeout(nativeUndoTimer);
  };
}
