// Run with node scripts/check-editor-canvas.cjs; no application credentials needed.
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { build } = require("esbuild");
const { chromium } = require("@playwright/test");

(async () => {
  const outdir = path.join(process.cwd(), ".esbuild-check-canvas");
  const bundle = await build({
    stdin: {
      contents: `
        import { init } from '@templatical/editor';
        import { createDefaultTemplateContent, createSectionBlock, createParagraphBlock, createTitleBlock, createImageBlock } from '@templatical/types';
        import { customizeTemplaticalEditor } from './components/templatical-editor';
        const svg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="#256248"/></svg>');
        const content = createDefaultTemplateContent();
        content.blocks = [
          createSectionBlock({
            children: [[
              createParagraphBlock({
                content: '<p>Edge to edge paragraph text</p><p>Second line here.</p>',
                styles: { padding: { top: 12, right: 12, bottom: 12, left: 12 } },
              }),
              createTitleBlock({
                content: 'Heading block title',
                level: 2,
                styles: { padding: { top: 12, right: 12, bottom: 12, left: 12 } },
              }),
              createImageBlock({ src: svg, alt: '', width: 300, align: 'center' }),
            ]],
          }),
          createSectionBlock({
            columns: '2',
            children: [
              [createParagraphBlock({ content: '<p>Left column</p>' })],
              [],
            ],
          }),
          createSectionBlock({
            columns: '3',
            children: [
              [createParagraphBlock({ content: '<p>Col 1</p>' })],
              [createParagraphBlock({ content: '<p>Col 2</p>' })],
              [createParagraphBlock({ content: '<p>Col 3</p>' })],
            ],
          }),
        ];
        window.savedPatches = [];
        let stored = { id: 'tpl-1', name: 'Test email', content };
        window.editor = await init({
          container: '#editor',
          changeDebounce: 250,
          lint: {},
          templates: {
            load: async () => JSON.parse(JSON.stringify(stored)),
            create: false,
            save: async (_id, patch) => {
              window.savedPatches.push(JSON.parse(JSON.stringify(patch)));
              stored = { ...stored, ...patch, updatedAt: new Date().toISOString() };
              return JSON.parse(JSON.stringify(stored));
            },
            autoSave: true,
          },
        });
        await window.editor.load('tpl-1');
        window.before = JSON.stringify(window.editor.getContent());
        window.restore = customizeTemplaticalEditor(document.querySelector('#editor'), window.editor);
        window.ready = true;
      `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    splitting: true,
    format: "esm",
    outdir,
    write: false,
    target: "es2022",
  });
  const outputFiles = new Map(
    bundle.outputFiles.map((file) => [
      "/" + path.basename(file.path),
      file.contents,
    ]),
  );
  const entryPath =
    "/" +
    path.basename(
      bundle.outputFiles.find((file) => file.path.endsWith("stdin.js")).path,
    );
  const server = http.createServer((request, response) => {
    if (outputFiles.has(request.url)) {
      response.setHeader("Content-Type", "text/javascript");
      response.end(outputFiles.get(request.url));
      return;
    }
    response.setHeader("Content-Type", "text/html");
    response.end(
      `<div id="editor" style="height:900px"></div><script type="module" src="${entryPath}"></script>`,
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({
      channel: process.env.PLAYWRIGHT_CHANNEL || "chrome",
      headless: true,
    });
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.waitForFunction(() => window.ready);
    // Before any save has happened, no persistent Saved badge is shown.
    assert.equal(
      await page.evaluate(() =>
        document
          .querySelector("#editor")
          .shadowRoot.querySelector('[data-testid="fm-save-status-saved"]'),
      ),
      null,
    );

    const bounds = () =>
      page.evaluate(() => {
        const root = document.querySelector("#editor").shadowRoot;
        const stage = root
          .querySelector(".tpl-canvas-stage")
          .getBoundingClientRect();
        const canvas = root
          .querySelector('[data-testid="canvas-wrapper"]')
          .getBoundingClientRect();
        return {
          left: stage.left - canvas.left,
          right: stage.right - canvas.right,
          width: canvas.width,
        };
      });
    for (const viewport of ["Desktop", "Mobile"]) {
      await page
        .locator("button")
        .filter({ hasText: new RegExp(`^${viewport}$`) })
        .click();
      await page.waitForFunction(() => {
        const root = document.querySelector("#editor").shadowRoot;
        return (
          root.querySelector('[data-testid="canvas-wrapper"]').getAnimations()
            .length === 0
        );
      });
      const measured = await bounds();
      assert.ok(
        Math.abs(measured.left) < 1 && Math.abs(measured.right) < 1,
        `${viewport}: ${JSON.stringify(measured)}`,
      );
      assert.ok(measured.width > 300);
    }
    await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      root.querySelector('.tpl-block[data-block-type="paragraph"]').click();
    });
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const tab = root.querySelector(".fm-section-tab");
      return (
        tab &&
        getComputedStyle(tab).opacity === "1" &&
        getComputedStyle(tab).pointerEvents === "auto"
      );
    });
    const tabPlacement = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const section = root
        .querySelector('.tpl-block[data-block-type="section"]')
        .getBoundingClientRect();
      const tab = root.querySelector(".fm-section-tab").getBoundingClientRect();
      return { gap: section.left - tab.right, tabWidth: tab.width };
    });
    assert.ok(
      tabPlacement.gap >= 4 && tabPlacement.tabWidth > 40,
      `section tab placement: ${JSON.stringify(tabPlacement)}`,
    );
    await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      root.querySelector(".fm-section-tab").click();
    });
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      return root
        .querySelector('.tpl-block[data-block-type="section"]')
        .classList.contains("tpl-block--selected");
    });
    assert.equal(
      await page.evaluate(
        () => JSON.stringify(window.editor.getContent()) === window.before,
      ),
      true,
    );

    // Switch back to Desktop viewport before testing image corner drag resize.
    await page
      .locator("button")
      .filter({ hasText: /^Desktop$/ })
      .click();
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      return (
        root.querySelector('[data-testid="canvas-wrapper"]').getAnimations()
          .length === 0
      );
    });
    await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      root.querySelector('.tpl-block[data-block-type="image"]').click();
    });
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const box = root.querySelector(".fm-image-resize-box");
      return box && getComputedStyle(box).display === "block";
    });

    const getImageWidth = () =>
      page.evaluate(() => {
        const section = window.editor.getContent().blocks[0];
        return section.children[0][2].width;
      });

    // Drag bottom-right corner left by 50px on a centered 300px image -> 200px.
    const seHandle = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const rect = root
        .querySelector('.fm-image-resize-handle[data-corner="se"]')
        .getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await page.mouse.move(seHandle.x, seHandle.y);
    await page.mouse.down();
    await page.mouse.move(seHandle.x - 50, seHandle.y - 25, { steps: 6 });
    const liveBadge = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      return root.querySelector(".fm-image-resize-badge")?.textContent;
    });
    assert.equal(liveBadge, "200px");
    await page.mouse.up();

    assert.equal(await getImageWidth(), 200);
    assert.equal(
      await page.evaluate(() =>
        document
          .querySelector("#editor")
          .shadowRoot.querySelector('.tpl-block[data-block-type="image"]')
          .classList.contains("tpl-block--selected"),
      ),
      true,
    );

    // Pressing Escape during drag cancels without changing width.
    const seAfterShrink = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const rect = root
        .querySelector('.fm-image-resize-handle[data-corner="se"]')
        .getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await page.mouse.move(seAfterShrink.x, seAfterShrink.y);
    await page.mouse.down();
    await page.mouse.move(seAfterShrink.x + 60, seAfterShrink.y + 30, {
      steps: 4,
    });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.equal(await getImageWidth(), 200);

    // Dragging outward past column width snaps to full width.
    await page.mouse.move(seAfterShrink.x, seAfterShrink.y);
    await page.mouse.down();
    await page.mouse.move(seAfterShrink.x + 260, seAfterShrink.y + 100, {
      steps: 6,
    });
    const fullBadge = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      return root.querySelector(".fm-image-resize-badge")?.textContent;
    });
    assert.equal(fullBadge, "Full width");
    await page.mouse.up();
    assert.equal(await getImageWidth(), "full");

    // Verify Option 1 custom column width dragging on 2-column and 3-column sections.
    const getSectionWidths = (sectionIndex) =>
      page.evaluate(
        (idx) => window.editor.getContent().blocks[idx].fmColumnWidths,
        sectionIndex,
      );

    await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const sections = root.querySelectorAll(
        '.tpl-block[data-block-type="section"]',
      );
      sections[1].click();
    });
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const section = root.querySelectorAll(
        '.tpl-block[data-block-type="section"]',
      )[1];
      const resizer = section?.querySelector(
        '.fm-column-resizer[data-divider-index="0"]',
      );
      return resizer && getComputedStyle(resizer).opacity === "1";
    });

    const getResizerCenter = (sectionIndex, dividerIndex) =>
      page.evaluate(
        ({ sIdx, dIdx }) => {
          const root = document.querySelector("#editor").shadowRoot;
          const section = root.querySelectorAll(
            '.tpl-block[data-block-type="section"]',
          )[sIdx];
          const rect = section
            .querySelector(`.fm-column-resizer[data-divider-index="${dIdx}"]`)
            .getBoundingClientRect();
          return {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          };
        },
        { sIdx: sectionIndex, dIdx: dividerIndex },
      );

    // Drag 2-column divider to an arbitrary non-preset split (~70% / 30%).
    const startHandle = await getResizerCenter(1, 0);
    await page.mouse.move(startHandle.x, startHandle.y);
    await page.mouse.down();
    await page.mouse.move(startHandle.x + 120, startHandle.y, { steps: 6 });
    const liveTwoColBadge = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const section = root.querySelectorAll(
        '.tpl-block[data-block-type="section"]',
      )[1];
      return section.querySelector(".fm-column-resizer-badge")?.textContent;
    });
    assert.match(liveTwoColBadge, /^\d+% \/ \d+%$/);
    await page.mouse.up();

    const widthsAfterDrag = await getSectionWidths(1);
    assert.ok(
      Array.isArray(widthsAfterDrag) &&
        widthsAfterDrag.length === 2 &&
        widthsAfterDrag[0] > 65 &&
        widthsAfterDrag[0] < 80 &&
        widthsAfterDrag[0] + widthsAfterDrag[1] === 100,
      `custom 2-col widths: ${JSON.stringify(widthsAfterDrag)}`,
    );
    const canvasCol0Width = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const section = root.querySelectorAll(
        '.tpl-block[data-block-type="section"]',
      )[1];
      const row = section.querySelector(".tpl\\:flex.tpl\\:gap-0");
      return row.children[0].style.width;
    });
    assert.equal(canvasCol0Width, `${widthsAfterDrag[0]}%`);

    // Dragging and pressing Escape cancels without changing widths.
    const afterDragHandle = await getResizerCenter(1, 0);
    await page.mouse.move(afterDragHandle.x, afterDragHandle.y);
    await page.mouse.down();
    await page.mouse.move(afterDragHandle.x - 160, afterDragHandle.y, {
      steps: 4,
    });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.deepEqual(await getSectionWidths(1), widthsAfterDrag);

    // Selecting a preset in the sidebar Columns dropdown clears custom fmColumnWidths.
    await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const selects = Array.from(root.querySelectorAll("select"));
      const columnsSelect = selects.find(
        (select) =>
          Array.from(select.options, (option) => option.value).join(",") ===
          "1,2,3,1-2,2-1",
      );
      columnsSelect.value = "1-2";
      columnsSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.waitForFunction(
      () =>
        window.editor.getContent().blocks[1].columns === "1-2" &&
        window.editor.getContent().blocks[1].fmColumnWidths === undefined,
    );

    // 3-column section exposes 2 dividers; dragging divider 0 updates cols 0 & 1 while preserving col 2.
    await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const sections = root.querySelectorAll(
        '.tpl-block[data-block-type="section"]',
      );
      sections[2].click();
    });
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const section = root.querySelectorAll(
        '.tpl-block[data-block-type="section"]',
      )[2];
      return section?.querySelectorAll(".fm-column-resizer").length === 2;
    });
    const threeColHandle = await getResizerCenter(2, 0);
    await page.mouse.move(threeColHandle.x, threeColHandle.y);
    await page.mouse.down();
    await page.mouse.move(threeColHandle.x - 60, threeColHandle.y, {
      steps: 6,
    });
    await page.mouse.up();

    const widthsThreeCol = await getSectionWidths(2);
    assert.ok(
      Array.isArray(widthsThreeCol) &&
        widthsThreeCol.length === 3 &&
        widthsThreeCol[0] < 30 &&
        widthsThreeCol[2] === 33 &&
        widthsThreeCol[0] + widthsThreeCol[1] + widthsThreeCol[2] === 100,
      `custom 3-col widths: ${JSON.stringify(widthsThreeCol)}`,
    );

    // Switching to Mobile stacks columns to 100% and hides dividers; Desktop restores custom widths.
    await page
      .locator("button")
      .filter({ hasText: /^Mobile$/ })
      .click();
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const section = root.querySelectorAll(
        '.tpl-block[data-block-type="section"]',
      )[2];
      const row = section.querySelector(".tpl\\:flex.tpl\\:gap-0");
      return (
        row.classList.contains("tpl:flex-col") &&
        row.children[0].style.width === "100%"
      );
    });
    await page
      .locator("button")
      .filter({ hasText: /^Desktop$/ })
      .click();
    await page.waitForFunction((expected) => {
      const root = document.querySelector("#editor").shadowRoot;
      const section = root.querySelectorAll(
        '.tpl-block[data-block-type="section"]',
      )[2];
      const row = section.querySelector(".tpl\\:flex.tpl\\:gap-0");
      return (
        root.querySelector('[data-testid="canvas-wrapper"]').getAnimations()
          .length === 0 &&
        !row.classList.contains("tpl:flex-col") &&
        row.children[0].style.width === expected
      );
    }, `${widthsThreeCol[0]}%`);

    // Verify Undo/Redo buttons and keyboard shortcuts across custom resizes, Delete key, and auto-save.
    const historyState = () =>
      page.evaluate(() => {
        const root = document.querySelector("#editor").shadowRoot;
        const undo = root.querySelector('[data-testid="fm-undo-button"]');
        const redo = root.querySelector('[data-testid="fm-redo-button"]');
        return {
          undoDisabled: undo?.disabled,
          redoDisabled: redo?.disabled,
        };
      });

    assert.deepEqual(await historyState(), {
      undoDisabled: false,
      redoDisabled: true,
    });

    // Click header Undo button to revert the 3-column drag back to default widths.
    await page.evaluate(() => {
      document
        .querySelector("#editor")
        .shadowRoot.querySelector('[data-testid="fm-undo-button"]')
        .click();
    });
    await page.waitForFunction(
      () => window.editor.getContent().blocks[2].fmColumnWidths === undefined,
    );
    assert.deepEqual(await historyState(), {
      undoDisabled: false,
      redoDisabled: false,
    });

    // Redo via Ctrl+Y restores the 3-column drag widths.
    await page.keyboard.press("Control+y");
    await page.waitForFunction(
      (expected) =>
        JSON.stringify(window.editor.getContent().blocks[2].fmColumnWidths) ===
        JSON.stringify(expected),
      widthsThreeCol,
    );

    // Delete selected 3rd section via keyboard, then Undo once -> restored; Undo again -> reverts 3-col drag (no double-record bug).
    await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      root.querySelectorAll('.tpl-block[data-block-type="section"]')[2].click();
    });
    await page.keyboard.press("Delete");
    await page.waitForFunction(
      () => window.editor.getContent().blocks.length === 2,
    );
    await page.keyboard.press("Control+z");
    await page.waitForFunction(
      () =>
        window.editor.getContent().blocks.length === 3 &&
        window.editor.getContent().blocks[2].fmColumnWidths !== undefined,
    );
    await page.keyboard.press("Control+z");
    await page.waitForFunction(
      () => window.editor.getContent().blocks[2].fmColumnWidths === undefined,
    );

    // Verify auto-save persists the undone state, clears isDirty, and keeps a subtle Saved check after the 3s flash ends.
    await page.waitForFunction(
      () => window.savedPatches.length > 0 && !window.editor.isDirty(),
    );
    const lastSaved = await page.evaluate(
      () => window.savedPatches[window.savedPatches.length - 1],
    );
    assert.equal(lastSaved.content.blocks.length, 3);
    assert.equal(lastSaved.content.blocks[2].fmColumnWidths, undefined);

    // Wait for Templatical's 3s temporary "Saved" banner to clear, then confirm our persistent Saved check stays visible at reduced opacity.
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const tempSaved = root.querySelector('[data-testid="save-status-saved"]');
      const persistent = root.querySelector(
        '[data-testid="fm-save-status-saved"]',
      );
      return (
        !tempSaved &&
        persistent &&
        getComputedStyle(persistent).display !== "none" &&
        parseFloat(getComputedStyle(persistent).opacity) < 0.6
      );
    });

    // Verify paragraph and heading (title) cursor style and click-anywhere caret placement.
    const paragraphTarget = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const p = root.querySelector(
        '.tpl-block[data-block-type="paragraph"] .tpl-text-content p',
      );
      const r = p.getBoundingClientRect();
      return { x: r.left + 65, y: r.top + 8 };
    });
    await page.mouse.click(paragraphTarget.x, paragraphTarget.y);
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const block = root.querySelector(
        '.tpl-block[data-block-type="paragraph"]',
      );
      return (
        block.classList.contains("tpl-block--selected") &&
        getComputedStyle(block.querySelector(".tpl-block-content")).cursor ===
          "text"
      );
    });
    // Single-clicking inside the selected paragraph enters edit mode at the clicked position (not end).
    await page.mouse.click(paragraphTarget.x, paragraphTarget.y);
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const pm = root.querySelector(
        '.tpl-block[data-block-type="paragraph"] .ProseMirror.ProseMirror-focused',
      );
      return Boolean(pm && getComputedStyle(pm).cursor === "text");
    });
    await page.waitForTimeout(40);
    await page.keyboard.type("MID");
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const ps = root.querySelectorAll(
        '.tpl-block[data-block-type="paragraph"] .ProseMirror p',
      );
      return (
        ps[0]?.textContent?.includes("MID") &&
        !ps[0]?.textContent?.endsWith("MID") &&
        ps[1]?.textContent === "Second line here."
      );
    });
    // Clicking outer block padding while editing keeps edit mode open and moves caret to start.
    const paragraphLeftPad = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const c = root.querySelector(
        '.tpl-block[data-block-type="paragraph"] .tpl-block-content',
      );
      const r = c.getBoundingClientRect();
      return { x: r.left + 3, y: r.top + 18 };
    });
    await page.mouse.click(paragraphLeftPad.x, paragraphLeftPad.y);
    await page.keyboard.type("START-");
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const p = root.querySelector(
        '.tpl-block[data-block-type="paragraph"] .ProseMirror p',
      );
      return p?.textContent?.startsWith("START-Edge");
    });

    // Same interaction for heading (title) block: select -> text cursor -> click to place caret -> padding click stays open.
    const titleTarget = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const h = root.querySelector(
        '.tpl-block[data-block-type="title"] .tpl-text-content',
      );
      const r = h.getBoundingClientRect();
      return { x: r.left + 95, y: r.top + r.height / 2 };
    });
    await page.mouse.click(titleTarget.x, titleTarget.y);
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const block = root.querySelector('.tpl-block[data-block-type="title"]');
      return (
        block.classList.contains("tpl-block--selected") &&
        getComputedStyle(block.querySelector(".tpl-block-content")).cursor ===
          "text"
      );
    });
    await page.mouse.click(titleTarget.x, titleTarget.y);
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const pm = root.querySelector(
        '.tpl-block[data-block-type="title"] .ProseMirror.ProseMirror-focused',
      );
      return Boolean(pm && getComputedStyle(pm).cursor === "text");
    });
    await page.waitForTimeout(40);
    await page.keyboard.type("X");
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const text =
        root.querySelector('.tpl-block[data-block-type="title"] .ProseMirror p')
          ?.textContent ?? "";
      return text.includes("X") && !text.endsWith("X");
    });

    // Verify block & accessibility warnings toggle sits beside dark mode toggle, defaults OFF (hiding all corner badges), and toggles them ON/OFF.
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const toggle = root.querySelector('[data-testid="fm-warnings-toggle"]');
      const badges = root.querySelectorAll(
        '.tpl-block > span[role="img"][title]',
      );
      return Boolean(toggle && badges.length >= 2);
    });
    const warningsDefault = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const toggle = root.querySelector('[data-testid="fm-warnings-toggle"]');
      const darkMode = root.querySelector(".tpl-dark-mode-toggle");
      const badges = Array.from(
        root.querySelectorAll('.tpl-block > span[role="img"][title]'),
      );
      return {
        afterDarkMode: darkMode?.nextElementSibling === toggle,
        pressed: toggle?.getAttribute("aria-pressed"),
        badgeCount: badges.length,
        allHidden: badges.every(
          (badge) => getComputedStyle(badge).display === "none",
        ),
      };
    });
    assert.equal(warningsDefault.afterDarkMode, true);
    assert.equal(warningsDefault.pressed, "false");
    assert.ok(warningsDefault.badgeCount >= 2);
    assert.equal(warningsDefault.allHidden, true);

    await page.evaluate(() => {
      document
        .querySelector("#editor")
        .shadowRoot.querySelector('[data-testid="fm-warnings-toggle"]')
        .click();
    });
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const toggle = root.querySelector('[data-testid="fm-warnings-toggle"]');
      const badges = Array.from(
        root.querySelectorAll('.tpl-block > span[role="img"][title]'),
      );
      return (
        toggle?.getAttribute("aria-pressed") === "true" &&
        badges.length >= 2 &&
        badges.every((badge) => getComputedStyle(badge).display !== "none")
      );
    });

    await page.evaluate(() => {
      document
        .querySelector("#editor")
        .shadowRoot.querySelector('[data-testid="fm-warnings-toggle"]')
        .click();
    });
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const toggle = root.querySelector('[data-testid="fm-warnings-toggle"]');
      const badges = Array.from(
        root.querySelectorAll('.tpl-block > span[role="img"][title]'),
      );
      return (
        toggle?.getAttribute("aria-pressed") === "false" &&
        badges.every((badge) => getComputedStyle(badge).display === "none")
      );
    });

    await page.evaluate(() => window.restore());
    assert.equal(
      await page.evaluate(() =>
        document
          .querySelector("#editor")
          .shadowRoot.querySelector(".fm-warnings-toggle"),
      ),
      null,
    );
    assert.equal(
      await page.evaluate(() =>
        document
          .querySelector("#editor")
          .shadowRoot.querySelector(".fm-history-controls"),
      ),
      null,
    );
    assert.equal(
      await page.evaluate(() =>
        document
          .querySelector("#editor")
          .shadowRoot.querySelector(".fm-saved-indicator"),
      ),
      null,
    );
    assert.equal(
      await page.evaluate(() =>
        document
          .querySelector("#editor")
          .shadowRoot.querySelector(".fm-section-tab-rail"),
      ),
      null,
    );
    assert.equal(
      await page.evaluate(() =>
        document
          .querySelector("#editor")
          .shadowRoot.querySelector(".fm-column-resizer"),
      ),
      null,
    );
    assert.equal(
      await page.evaluate(() =>
        document
          .querySelector("#editor")
          .shadowRoot.querySelector(".fm-image-resize-box"),
      ),
      null,
    );
    const original = await bounds();
    assert.ok(
      Math.abs(original.left + 96) < 1 && Math.abs(original.right - 96) < 1,
    );
    console.log(
      "Editor canvas passed: desktop/mobile edges match content; floating section tab selects parent section; image corner drag resizes and snaps to full width; custom 2- and 3-column dividers drag, cancel on Escape, reset from sidebar, and stack on mobile; unified Undo/Redo buttons & shortcuts work across resizes and Delete without double-record; debounced auto-save persists changes and clears dirty state; cleanup restores SDK styling.",
    );
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
