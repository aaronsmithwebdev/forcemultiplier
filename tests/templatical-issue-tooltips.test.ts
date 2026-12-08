import test from "node:test";
import assert from "node:assert/strict";
import type { LintIssue } from "@templatical/quality";
import type { ImageBlock, TemplateContent } from "@templatical/types";
import {
  computeCornerResizeWidth,
  findImageBlock,
  issueMessagesByBlock,
  syncImageResizeHandles,
  syncSectionTabs,
  withUpdatedImageBlock,
} from "../components/templatical-editor";

test("block tooltips include every error and warning for that block", () => {
  const issues = [
    { blockId: "title", severity: "error", message: "Heading level skipped" },
    { blockId: "title", severity: "warning", message: "Text is too small" },
    { blockId: "title", severity: "info", message: "Advisory" },
    { blockId: "other", severity: "warning", message: "Missing alt text" },
    { blockId: null, severity: "error", message: "Template issue" },
  ] as LintIssue[];

  assert.deepEqual(issueMessagesByBlock(issues).get("title"), [
    "Heading level skipped",
    "Text is too small",
  ]);
  assert.deepEqual(issueMessagesByBlock(issues).get("other"), [
    "Missing alt text",
  ]);
  assert.equal(issueMessagesByBlock(issues).size, 2);
});

test("syncSectionTabs injects one accessible tab per section block idempotently", () => {
  type FakeEl = {
    tagName: string;
    className: string;
    type?: string;
    title?: string;
    innerHTML: string;
    attrs: Record<string, string>;
    children: FakeEl[];
    setAttribute(name: string, value: string): void;
    appendChild(child: FakeEl): FakeEl;
    querySelector(selector: string): FakeEl | null;
  };
  const makeEl = (tagName: string): FakeEl => {
    const el: FakeEl = {
      tagName,
      className: "",
      innerHTML: "",
      attrs: {},
      children: [],
      setAttribute(name, value) {
        this.attrs[name] = value;
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      querySelector(selector) {
        if (selector === ":scope > .fm-section-tab-rail") {
          return (
            this.children.find((c) => c.className === "fm-section-tab-rail") ??
            null
          );
        }
        return null;
      },
    };
    return el;
  };

  const sectionA = makeEl("div");
  const sectionB = makeEl("div");
  const fakeRoot = {
    querySelectorAll(selector: string) {
      assert.equal(selector, '.tpl-block[data-block-type="section"]');
      return [sectionA, sectionB];
    },
  } as unknown as ParentNode;
  const fakeDoc = {
    createElement: (tag: string) => makeEl(tag),
  } as unknown as Document;

  syncSectionTabs(fakeRoot, fakeDoc);
  syncSectionTabs(fakeRoot, fakeDoc);

  for (const section of [sectionA, sectionB]) {
    assert.equal(section.children.length, 1);
    const rail = section.children[0];
    assert.equal(rail.className, "fm-section-tab-rail");
    assert.equal(rail.children.length, 1);
    const btn = rail.children[0];
    assert.equal(btn.tagName, "button");
    assert.equal(btn.type, "button");
    assert.equal(btn.className, "fm-section-tab");
    assert.equal(btn.attrs["aria-label"], "Select section");
    assert.match(btn.innerHTML, /Section/);
  }
});

test("computeCornerResizeWidth handles corners, alignment, clamping, and full-width snap", () => {
  assert.deepEqual(
    computeCornerResizeWidth({
      startWidth: 300,
      deltaX: 40,
      corner: "se",
      align: "left",
      maxWidth: 560,
    }),
    { width: 340, previewPx: 340 },
  );

  // Center-aligned images double the width delta so the dragged corner tracks the cursor 1:1.
  assert.deepEqual(
    computeCornerResizeWidth({
      startWidth: 300,
      deltaX: 40,
      corner: "ne",
      align: "center",
      maxWidth: 560,
    }),
    { width: 380, previewPx: 380 },
  );

  // Left-side corners expand when dragged left (negative deltaX).
  assert.deepEqual(
    computeCornerResizeWidth({
      startWidth: 300,
      deltaX: -50,
      corner: "nw",
      align: "right",
      maxWidth: 560,
    }),
    { width: 350, previewPx: 350 },
  );

  // Clamps to minimum width.
  assert.deepEqual(
    computeCornerResizeWidth({
      startWidth: 60,
      deltaX: -200,
      corner: "se",
      align: "left",
      maxWidth: 560,
    }),
    { width: 20, previewPx: 20 },
  );

  // Snaps to full width when dragged outward within threshold of column width.
  assert.deepEqual(
    computeCornerResizeWidth({
      startWidth: 500,
      deltaX: 55,
      corner: "se",
      align: "left",
      maxWidth: 560,
    }),
    { width: "full", previewPx: 560 },
  );

  // Shrinking from full width leaves full immediately instead of sticking.
  assert.deepEqual(
    computeCornerResizeWidth({
      startWidth: 560,
      deltaX: -4,
      corner: "se",
      align: "left",
      maxWidth: 560,
    }),
    { width: 556, previewPx: 556 },
  );
});

test("findImageBlock and withUpdatedImageBlock update top-level and nested section images", () => {
  const baseImage = (
    id: string,
    width: number | "full",
    height?: number,
  ): ImageBlock => ({
    id,
    type: "image",
    src: "https://example.com/photo.png",
    alt: "Photo",
    width,
    ...(height !== undefined ? { height } : {}),
    align: "center",
    styles: { padding: { top: 0, right: 0, bottom: 0, left: 0 } },
  });

  const content: TemplateContent = {
    settings: {
      width: 600,
      backgroundColor: "#ffffff",
      textColor: "#111111",
      linkUnderline: true,
      fontFamily: "Arial",
      locale: "en",
    },
    blocks: [
      baseImage("img-top", "full"),
      {
        id: "sec-1",
        type: "section",
        columns: "2",
        styles: { padding: { top: 0, right: 0, bottom: 0, left: 0 } },
        children: [[baseImage("img-nested", 240, 120)], []],
      },
    ],
  };

  assert.equal(findImageBlock(content.blocks, "img-nested")?.width, 240);
  assert.equal(findImageBlock(content.blocks, "sec-1"), null);

  const unchanged = withUpdatedImageBlock(content, "img-top", {
    width: "full",
  });
  assert.equal(unchanged.changed, false);
  assert.equal(unchanged.content, content);

  const resizedNested = withUpdatedImageBlock(content, "img-nested", {
    width: 300,
    height: 150,
  });
  assert.equal(resizedNested.changed, true);
  assert.equal(
    findImageBlock(resizedNested.content.blocks, "img-nested")?.width,
    300,
  );
  assert.equal(
    findImageBlock(resizedNested.content.blocks, "img-nested")?.height,
    150,
  );
  // Original content was not mutated.
  assert.equal(findImageBlock(content.blocks, "img-nested")?.width, 240);

  // Snapping a fixed-height image to full width clears height so it stays proportional.
  const snappedFull = withUpdatedImageBlock(
    resizedNested.content,
    "img-nested",
    {
      width: "full",
      height: 150,
    },
  );
  assert.equal(snappedFull.changed, true);
  const fullImg = findImageBlock(snappedFull.content.blocks, "img-nested");
  assert.equal(fullImg?.width, "full");
  assert.equal(fullImg?.height, undefined);
});

test("syncImageResizeHandles injects 4 corner handles idempotently and removes overlay when image disappears", () => {
  type FakeEl = {
    tagName: string;
    className: string;
    type?: string;
    tabIndex?: number;
    attrs: Record<string, string>;
    style: Record<string, string>;
    children: FakeEl[];
    rect: { left: number; top: number; width: number; height: number };
    removed: boolean;
    setAttribute(name: string, value: string): void;
    getAttribute(name: string): string | null;
    removeAttribute(name: string): void;
    appendChild(child: FakeEl): FakeEl;
    remove(): void;
    getBoundingClientRect(): {
      left: number;
      top: number;
      width: number;
      height: number;
    };
    querySelector(selector: string): FakeEl | null;
  };

  const makeEl = (
    tagName: string,
    rect = { left: 0, top: 0, width: 0, height: 0 },
  ): FakeEl => {
    const el: FakeEl = {
      tagName,
      className: "",
      attrs: {},
      style: {},
      children: [],
      rect,
      removed: false,
      setAttribute(name, value) {
        this.attrs[name] = value;
      },
      getAttribute(name) {
        return name in this.attrs ? this.attrs[name] : null;
      },
      removeAttribute(name) {
        delete this.attrs[name];
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      remove() {
        this.removed = true;
      },
      getBoundingClientRect() {
        return this.rect;
      },
      querySelector(selector) {
        if (selector === '[data-testid="image-drop-zone"]') {
          return (
            this.children.find(
              (c) => c.attrs["data-testid"] === "image-drop-zone",
            ) ?? null
          );
        }
        if (selector === ":scope > img, :scope > a > img") {
          for (const child of this.children) {
            if (child.tagName === "img") return child;
            if (child.tagName === "a") {
              const nested = child.children.find((c) => c.tagName === "img");
              if (nested) return nested;
            }
          }
          return null;
        }
        if (selector === ":scope > .fm-image-resize-box") {
          return (
            this.children.find(
              (c) => !c.removed && c.className === "fm-image-resize-box",
            ) ?? null
          );
        }
        return null;
      },
    };
    return el;
  };

  const imgBlock = makeEl("div");
  const zone = makeEl("div", { left: 20, top: 10, width: 560, height: 200 });
  zone.setAttribute("data-testid", "image-drop-zone");
  const link = makeEl("a");
  const img = makeEl("img", { left: 150, top: 10, width: 300, height: 200 });
  link.appendChild(img);
  zone.appendChild(link);
  imgBlock.appendChild(zone);

  const fakeRoot = {
    querySelectorAll(selector: string) {
      assert.equal(selector, '.tpl-block[data-block-type="image"]');
      return [imgBlock];
    },
  } as unknown as ParentNode;
  const fakeDoc = {
    createElement: (tag: string) => makeEl(tag),
  } as unknown as Document;

  syncImageResizeHandles(fakeRoot, fakeDoc);
  syncImageResizeHandles(fakeRoot, fakeDoc);

  const box = zone.querySelector(":scope > .fm-image-resize-box");
  assert.ok(box);
  assert.equal(box.style.left, "130px");
  assert.equal(box.style.top, "0px");
  assert.equal(box.style.width, "300px");
  assert.equal(box.style.height, "200px");
  assert.equal(box.getAttribute("data-empty"), null);

  const handles = box.children.filter(
    (c) => c.className === "fm-image-resize-handle",
  );
  assert.deepEqual(
    handles.map((h) => h.getAttribute("data-corner")),
    ["nw", "ne", "sw", "se"],
  );
  assert.equal(
    box.children.filter((c) => c.className === "fm-image-resize-badge").length,
    1,
  );

  // When the image has not loaded yet (0px dimensions), overlay is marked empty.
  img.rect = { left: 150, top: 10, width: 0, height: 0 };
  syncImageResizeHandles(fakeRoot, fakeDoc);
  assert.equal(box.getAttribute("data-empty"), "true");

  // Removing the image removes the resize overlay.
  zone.children = zone.children.filter((c) => c !== link);
  syncImageResizeHandles(fakeRoot, fakeDoc);
  assert.equal(box.removed, true);
});
