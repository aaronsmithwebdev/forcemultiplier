import type { TemplaticalEditor } from "@templatical/editor";
import { lintTemplate, type LintIssue } from "@templatical/quality";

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
const SECTION_ICON_SVG =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="M15 3v18"/></svg>';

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

export function customizeTemplaticalEditor(
  container: HTMLElement,
  editor: TemplaticalEditor,
) {
  // shortcut: Depends on Templatical's badge/section markup; use its API when it exposes issue text and parent-section selection.
  const root = container.shadowRoot ?? container;
  // Templatical adds 96px of stage background on each side of the email.
  // ponytail: Uses SDK markup until it exposes a canvas-stage width option and section handle.
  const style = document.createElement("style");
  style.textContent = CUSTOM_EDITOR_CSS;
  root.appendChild(style);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function update() {
    syncSectionTabs(root);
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
    if (event.target.closest('.tpl-block > span[role="img"][title]')) update();
  }

  const observer = new MutationObserver(schedule);
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["title"],
  });
  root.addEventListener("mouseover", onMouseOver);
  schedule();

  return () => {
    observer.disconnect();
    style.remove();
    for (const rail of root.querySelectorAll(`.${SECTION_TAB_RAIL_CLASS}`))
      rail.remove();
    root.removeEventListener("mouseover", onMouseOver);
    clearTimeout(timer);
  };
}
