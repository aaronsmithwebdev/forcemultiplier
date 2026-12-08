import type { TemplaticalEditor } from "@templatical/editor";
import { lintTemplate, type LintIssue } from "@templatical/quality";
import type { Block, ImageBlock, TemplateContent } from "@templatical/types";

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
const IMAGE_RESIZE_BOX_CLASS = "fm-image-resize-box";
const IMAGE_RESIZE_HANDLE_CLASS = "fm-image-resize-handle";
const IMAGE_RESIZE_BADGE_CLASS = "fm-image-resize-badge";
const MIN_IMAGE_WIDTH = 20;
const FULL_WIDTH_SNAP_PX = 6;
const SECTION_ICON_SVG =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="M15 3v18"/></svg>';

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
`;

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

export function customizeTemplaticalEditor(
  container: HTMLElement,
  editor: TemplaticalEditor,
) {
  // shortcut: Depends on Templatical's badge/section/image markup; use its API when it exposes issue text, parent-section selection, and image resize hooks.
  const root = container.shadowRoot ?? container;
  // Templatical adds 96px of stage background on each side of the email.
  // ponytail: Uses SDK markup until it exposes a canvas-stage width option, section handle, and updateBlock() API (setContent bypasses Templatical's undo stack).
  const style = document.createElement("style");
  style.textContent = CUSTOM_EDITOR_CSS;
  root.appendChild(style);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let activeDragCleanup: (() => void) | null = null;
  let clearSuppressedClick: (() => void) | null = null;

  const observedElements = new WeakSet<Element>();
  const resizeObserver =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          if (!activeDragCleanup)
            syncImageResizeHandles(root, document, observeResizeTarget);
        })
      : null;

  function observeResizeTarget(element: HTMLElement) {
    if (!resizeObserver || observedElements.has(element)) return;
    observedElements.add(element);
    resizeObserver.observe(element);
  }

  function update() {
    syncSectionTabs(root);
    if (!activeDragCleanup) {
      syncImageResizeHandles(root, document, observeResizeTarget);
    }
    const messages = issueMessagesByBlock(lintTemplate(editor.getContent()));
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
    if (event.target.closest('.tpl-block[data-block-type="section"]'))
      syncSectionTabs(root);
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

  function onRootClick() {
    if (!activeDragCleanup) {
      requestAnimationFrame(() =>
        syncImageResizeHandles(root, document, observeResizeTarget),
      );
    }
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

  function onPointerDown(event: Event) {
    if (!(event instanceof PointerEvent) || event.button !== 0) return;
    if (!(event.target instanceof Element)) return;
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
    const onlyResizeBox = records.every(
      (record) =>
        record.target instanceof Element &&
        record.target.closest(`.${IMAGE_RESIZE_BOX_CLASS}`) !== null,
    );
    if (onlyResizeBox) return;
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
  root.addEventListener("click", onRootClick);
  root.addEventListener("load", onImageLoad, true);
  schedule();

  return () => {
    activeDragCleanup?.();
    clearSuppressedClick?.();
    resizeObserver?.disconnect();
    observer.disconnect();
    style.remove();
    for (const rail of root.querySelectorAll(`.${SECTION_TAB_RAIL_CLASS}`))
      rail.remove();
    for (const box of root.querySelectorAll(`.${IMAGE_RESIZE_BOX_CLASS}`))
      box.remove();
    root.removeEventListener("mouseover", onMouseOver);
    root.removeEventListener("pointerdown", onPointerDown);
    root.removeEventListener("click", onRootClick);
    root.removeEventListener("load", onImageLoad, true);
    clearTimeout(timer);
  };
}
