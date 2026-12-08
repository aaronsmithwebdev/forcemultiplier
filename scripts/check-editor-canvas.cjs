// Run with node scripts/check-editor-canvas.cjs; no application credentials needed.
const assert = require("node:assert/strict");
const http = require("node:http");
const { build } = require("esbuild");
const { chromium } = require("@playwright/test");

(async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import { init } from '@templatical/editor';
        import { createDefaultTemplateContent, createSectionBlock, createParagraphBlock, createImageBlock } from '@templatical/types';
        import { customizeTemplaticalEditor } from './components/templatical-editor';
        const svg = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="#256248"/></svg>');
        const content = createDefaultTemplateContent();
        content.blocks = [
          createSectionBlock({
            children: [[
              createParagraphBlock({ content: '<p>Edge to edge</p>' }),
              createImageBlock({ src: svg, alt: 'Sample graphic', width: 300, align: 'center' }),
            ]],
          }),
          createSectionBlock({
            columns: '2',
            children: [
              [createParagraphBlock({ content: '<p>Left column</p>' })],
              [createParagraphBlock({ content: '<p>Right column</p>' })],
            ],
          }),
        ];
        window.editor = await init({ container: '#editor', content });
        window.before = JSON.stringify(window.editor.getContent());
        window.restore = customizeTemplaticalEditor(document.querySelector('#editor'), window.editor);
        window.ready = true;
      `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: "esm",
    write: false,
    target: "es2022",
  });
  const server = http.createServer((request, response) => {
    response.setHeader(
      "Content-Type",
      request.url === "/editor.js" ? "text/javascript" : "text/html",
    );
    response.end(
      request.url === "/editor.js"
        ? bundle.outputFiles[0].contents
        : '<div id="editor" style="height:900px"></div><script type="module" src="/editor.js"></script>',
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
        return section.children[0][1].width;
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

    // Verify 2-column section preset divider drag resize (2 -> 2-1 -> Escape cancel -> 1-2).
    const getTwoColLayout = () =>
      page.evaluate(() => window.editor.getContent().blocks[1].columns);

    await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const sections = root.querySelectorAll(
        '.tpl-block[data-block-type="section"]',
      );
      sections[1].click();
    });
    await page.waitForFunction(() => {
      const root = document.querySelector("#editor").shadowRoot;
      const resizer = root.querySelector(".fm-column-resizer");
      return resizer && getComputedStyle(resizer).opacity === "1";
    });
    assert.equal(await getTwoColLayout(), "2");

    const getResizerCenter = () =>
      page.evaluate(() => {
        const root = document.querySelector("#editor").shadowRoot;
        const rect = root
          .querySelector(".fm-column-resizer")
          .getBoundingClientRect();
        return {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        };
      });

    // Drag right to switch from 50/50 ("2") to 67/33 ("2-1").
    const startHandle = await getResizerCenter();
    await page.mouse.move(startHandle.x, startHandle.y);
    await page.mouse.down();
    await page.mouse.move(startHandle.x + 120, startHandle.y, { steps: 6 });
    const badge21 = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      return root.querySelector(".fm-column-resizer-badge")?.textContent;
    });
    assert.equal(badge21, "67% / 33%");
    await page.mouse.up();
    assert.equal(await getTwoColLayout(), "2-1");

    // Drag left and press Escape to cancel without changing preset.
    const after21Handle = await getResizerCenter();
    await page.mouse.move(after21Handle.x, after21Handle.y);
    await page.mouse.down();
    await page.mouse.move(after21Handle.x - 220, after21Handle.y, { steps: 4 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.equal(await getTwoColLayout(), "2-1");

    // Drag left and release to switch to 33/67 ("1-2").
    await page.mouse.move(after21Handle.x, after21Handle.y);
    await page.mouse.down();
    await page.mouse.move(after21Handle.x - 220, after21Handle.y, { steps: 6 });
    const badge12 = await page.evaluate(() => {
      const root = document.querySelector("#editor").shadowRoot;
      return root.querySelector(".fm-column-resizer-badge")?.textContent;
    });
    assert.equal(badge12, "33% / 67%");
    await page.mouse.up();
    assert.equal(await getTwoColLayout(), "1-2");

    await page.evaluate(() => window.restore());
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
      "Editor canvas passed: desktop/mobile edges match content; floating section tab selects parent section; image corner drag resizes and snaps to full width; 2-column divider drags between 1-2, 2, and 2-1; cleanup restores SDK styling.",
    );
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
