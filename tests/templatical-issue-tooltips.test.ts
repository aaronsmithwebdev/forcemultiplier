import test from "node:test";
import assert from "node:assert/strict";
import type { LintIssue } from "@templatical/quality";
import type { ImageBlock, TemplateContent } from "@templatical/types";
import {
  collectEditableTextBlocks,
  computeCaretTextAnchor,
  computeCornerResizeWidth,
  findImageBlock,
  issueMessagesByBlock,
  resolveCaretTextAnchor,
  syncImageResizeHandles,
  syncSectionColumnResizers,
  syncSectionTabs,
  syncWarningsToggle,
  withUpdatedImageBlock,
} from "../components/templatical-editor";
import {
  computeDraggedColumnWidths,
  findSectionBlock,
  getValidCustomColumnWidths,
  withUpdatedSectionColumnWidths,
  type SectionBlockWithCustomWidths,
} from "../lib/column-widths";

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

test("computeDraggedColumnWidths resizes 2- and 3-column sections with clamping and soft snaps", () => {
  // Arbitrary free-form split on 2 columns.
  assert.deepEqual(
    computeDraggedColumnWidths({
      startWidths: [50, 50],
      dividerIndex: 0,
      deltaPct: -20,
    }),
    [30, 70],
  );

  // Soft snap within 1.5% of 25%, 33%, 50%, 67%, 75%.
  assert.deepEqual(
    computeDraggedColumnWidths({
      startWidths: [50, 50],
      dividerIndex: 0,
      deltaPct: -24.1,
    }),
    [25, 75],
  );
  assert.deepEqual(
    computeDraggedColumnWidths({
      startWidths: [30, 70],
      dividerIndex: 0,
      deltaPct: 20.8,
    }),
    [50, 50],
  );

  // Clamps to 15% minimum per column.
  assert.deepEqual(
    computeDraggedColumnWidths({
      startWidths: [50, 50],
      dividerIndex: 0,
      deltaPct: -45,
    }),
    [15, 85],
  );

  // 3-column drag of divider 0 adjusts only columns 0 & 1 and preserves column 2.
  assert.deepEqual(
    computeDraggedColumnWidths({
      startWidths: [33.33, 33.33, 33.34],
      dividerIndex: 0,
      deltaPct: -8,
    }),
    [25, 42, 33],
  );

  // 3-column drag of divider 1 adjusts only columns 1 & 2 and preserves column 0.
  assert.deepEqual(
    computeDraggedColumnWidths({
      startWidths: [25, 42, 33],
      dividerIndex: 1,
      deltaPct: 8,
    }),
    [25, 50, 25],
  );
});

test("getValidCustomColumnWidths and withUpdatedSectionColumnWidths validate, update, and reset cleanly", () => {
  const twoCol: SectionBlockWithCustomWidths = {
    id: "sec-two",
    type: "section",
    columns: "2",
    styles: { padding: { top: 0, right: 0, bottom: 0, left: 0 } },
    children: [[], []],
  };
  const threeCol: SectionBlockWithCustomWidths = {
    id: "sec-three",
    type: "section",
    columns: "3",
    fmColumnWidths: [30, 70], // Stale 2-column widths after switching to 3 columns.
    styles: { padding: { top: 0, right: 0, bottom: 0, left: 0 } },
    children: [[], [], []],
  };

  assert.equal(getValidCustomColumnWidths(threeCol), null);
  assert.deepEqual(
    getValidCustomColumnWidths({ ...twoCol, fmColumnWidths: [28, 72] }),
    [28, 72],
  );
  assert.equal(
    getValidCustomColumnWidths({ ...twoCol, fmColumnWidths: [20, 20] }),
    null,
  );

  const content: TemplateContent = {
    settings: {
      width: 600,
      backgroundColor: "#ffffff",
      textColor: "#111111",
      linkUnderline: true,
      fontFamily: "Arial",
      locale: "en",
    },
    blocks: [twoCol, threeCol],
  };

  const resized = withUpdatedSectionColumnWidths(content, "sec-two", [28, 72]);
  assert.equal(resized.changed, true);
  assert.deepEqual(
    findSectionBlock(resized.content.blocks, "sec-two")?.fmColumnWidths,
    [28, 72],
  );
  // Original content untouched.
  assert.equal(
    findSectionBlock(content.blocks, "sec-two")?.fmColumnWidths,
    undefined,
  );

  // Dragging back to native 50/50 clears fmColumnWidths instead of leaving redundant data.
  const backToEqual = withUpdatedSectionColumnWidths(
    resized.content,
    "sec-two",
    [50, 50],
  );
  assert.equal(backToEqual.changed, true);
  assert.equal(
    findSectionBlock(backToEqual.content.blocks, "sec-two")?.fmColumnWidths,
    undefined,
  );

  // Explicit undefined clears custom widths (e.g. sidebar Columns dropdown change).
  const cleared = withUpdatedSectionColumnWidths(
    resized.content,
    "sec-two",
    undefined,
  );
  assert.equal(cleared.changed, true);
  assert.equal(
    findSectionBlock(cleared.content.blocks, "sec-two")?.fmColumnWidths,
    undefined,
  );
});

test("syncSectionColumnResizers applies custom widths, injects N-1 dividers, stacks on mobile, and cleans up", () => {
  type FakeEl = {
    tagName: string;
    className: string;
    type?: string;
    title?: string;
    tabIndex?: number;
    attrs: Record<string, string>;
    style: Record<string, string>;
    children: FakeEl[];
    rect: {
      left: number;
      top: number;
      width: number;
      height: number;
      right: number;
    };
    stacked: boolean;
    removed: boolean;
    parentSection?: FakeEl;
    classList: { contains(cls: string): boolean };
    setAttribute(name: string, value: string): void;
    getAttribute(name: string): string | null;
    removeAttribute(name: string): void;
    appendChild(child: FakeEl): FakeEl;
    remove(): void;
    closest(selector: string): FakeEl | null;
    getBoundingClientRect(): {
      left: number;
      top: number;
      width: number;
      height: number;
      right: number;
    };
    querySelectorAll(selector: string): FakeEl[];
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
      rect: { ...rect, right: rect.left + rect.width },
      stacked: false,
      removed: false,
      classList: {
        contains(cls) {
          return cls === "tpl:flex-col" && el.stacked;
        },
      },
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
      closest(selector) {
        if (selector === ".tpl-block") return this.parentSection ?? this;
        return null;
      },
      getBoundingClientRect() {
        return this.rect;
      },
      querySelectorAll(selector) {
        if (selector === ":scope > .fm-column-resizer") {
          return this.children.filter(
            (c) => !c.removed && c.className === "fm-column-resizer",
          );
        }
        if (selector === ".tpl\\:flex.tpl\\:gap-0") {
          return this.children.filter((c) => c.className.includes("tpl:flex"));
        }
        return [];
      },
    };
    return el;
  };

  const section = makeEl("div", {
    left: 100,
    top: 20,
    width: 600,
    height: 200,
  });
  section.setAttribute("data-block-id", "sec-3");
  const row = makeEl("div", { left: 120, top: 30, width: 600, height: 180 });
  row.className = "tpl:flex tpl:gap-0";
  row.parentSection = section;
  const col0 = makeEl("div", { left: 120, top: 30, width: 150, height: 180 });
  const col1 = makeEl("div", { left: 270, top: 30, width: 300, height: 180 });
  const col2 = makeEl("div", { left: 570, top: 30, width: 150, height: 180 });
  row.appendChild(col0);
  row.appendChild(col1);
  row.appendChild(col2);
  section.appendChild(row);

  const fakeRoot = {
    querySelectorAll(selector: string) {
      assert.equal(selector, '.tpl-block[data-block-type="section"]');
      return [section];
    },
  } as unknown as ParentNode;
  const fakeDoc = {
    createElement: (tag: string) => makeEl(tag),
  } as unknown as Document;

  const threeColBlocks: SectionBlockWithCustomWidths[] = [
    {
      id: "sec-3",
      type: "section",
      columns: "3",
      fmColumnWidths: [25, 50, 25],
      styles: { padding: { top: 0, right: 0, bottom: 0, left: 0 } },
      children: [[], [], []],
    },
  ];

  syncSectionColumnResizers(fakeRoot, threeColBlocks, fakeDoc);
  syncSectionColumnResizers(fakeRoot, threeColBlocks, fakeDoc);

  assert.equal(col0.style.width, "25%");
  assert.equal(col1.style.width, "50%");
  assert.equal(col2.style.width, "25%");

  const resizers = section.querySelectorAll(":scope > .fm-column-resizer");
  assert.equal(resizers.length, 2);
  assert.deepEqual(
    resizers.map((r) => r.getAttribute("data-divider-index")),
    ["0", "1"],
  );
  assert.equal(resizers[0].style.left, "170px");
  assert.equal(resizers[1].style.left, "470px");

  // Stacked mobile layout restores 100% column widths and hides dividers.
  row.stacked = true;
  syncSectionColumnResizers(fakeRoot, threeColBlocks, fakeDoc);
  assert.equal(col0.style.width, "100%");
  assert.equal(col1.style.width, "100%");
  assert.equal(col2.style.width, "100%");
  assert.equal(resizers[0].getAttribute("data-empty"), "true");
  assert.equal(resizers[1].getAttribute("data-empty"), "true");

  // Switching to 1 column removes all dividers.
  row.stacked = false;
  syncSectionColumnResizers(
    fakeRoot,
    [{ ...threeColBlocks[0], columns: "1", children: [[]] }],
    fakeDoc,
  );
  assert.equal(resizers[0].removed, true);
  assert.equal(resizers[1].removed, true);
});

test("computeCaretTextAnchor and resolveCaretTextAnchor map static text blocks to ProseMirror accurately", () => {
  type FakeNode = {
    nodeType: number;
    parentNode: FakeElement | null;
    childNodes: FakeNode[];
    data?: string;
    textContent?: string;
  };
  type FakeElement = FakeNode & {
    tagName: string;
    attrs: Record<string, string>;
    className: string;
    matches(selector: string): boolean;
    contains(node: FakeNode): boolean;
  };

  const makeText = (data: string): FakeNode => ({
    nodeType: 3,
    parentNode: null,
    childNodes: [],
    data,
    textContent: data,
  });

  const makeEl = (
    tagName: string,
    children: FakeNode[] = [],
    opts: { attrs?: Record<string, string>; className?: string } = {},
  ): FakeElement => {
    const el: FakeElement = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      parentNode: null,
      childNodes: [],
      attrs: opts.attrs ?? {},
      className: opts.className ?? "",
      matches(selector) {
        return selector.split(",").some((part) => {
          const trimmed = part.trim();
          if (trimmed === "[data-merge-tag]")
            return "data-merge-tag" in this.attrs;
          if (trimmed === "[data-logic-merge-tag]")
            return "data-logic-merge-tag" in this.attrs;
          if (trimmed === ".tpl-merge-tag-node")
            return this.className.split(/\s+/).includes("tpl-merge-tag-node");
          if (trimmed === '[contenteditable="false"]')
            return this.attrs.contenteditable === "false";
          return false;
        });
      },
      contains(target) {
        let cur: FakeNode | null = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      },
    };
    for (const child of children) {
      child.parentNode = el;
      el.childNodes.push(child);
    }
    return el;
  };

  // Multi-paragraph static view with inline formatting and a merge tag pill.
  const staticP1Lead = makeText("Hello ");
  const staticP1Tag = makeEl("span", [makeText("First Name")], {
    attrs: { "data-merge-tag": "{{first_name}}" },
  });
  const staticP1Tail = makeText(", welcome!");
  const staticP2Text = makeText("Second line");
  const staticContainer = makeEl("div", [
    makeEl("p", [staticP1Lead, staticP1Tag, makeEl("strong", [staticP1Tail])]),
    makeEl("p", [staticP2Text]),
  ]) as unknown as HTMLElement;

  // Matching ProseMirror DOM with atom NodeView for the merge tag.
  const pmP1Lead = makeText("Hello ");
  const pmP1Atom = makeEl("span", [makeText("First Name")], {
    className: "tpl-merge-tag-node",
    attrs: { contenteditable: "false" },
  });
  const pmP1Tail = makeText(", welcome!");
  const pmP2Text = makeText("Second line");
  const pmContainer = makeEl("div", [
    makeEl("p", [pmP1Lead, pmP1Atom, makeEl("strong", [pmP1Tail])]),
    makeEl("p", [pmP2Text]),
  ]) as unknown as HTMLElement;

  assert.equal(collectEditableTextBlocks(staticContainer).length, 2);

  // Caret after merge tag in paragraph 1 maps to the exact same offset in ProseMirror.
  const afterTagAnchor = computeCaretTextAnchor(staticContainer, {
    node: staticP1Tail as unknown as Node,
    offset: 5,
  });
  assert.deepEqual(afterTagAnchor, {
    blockIndex: 0,
    offsetInBlock: 11,
    flatOffset: 11,
  });
  const resolvedAfterTag = resolveCaretTextAnchor(pmContainer, afterTagAnchor);
  assert.equal(resolvedAfterTag.node, pmP1Tail);
  assert.equal(resolvedAfterTag.offset, 5);

  // End of paragraph 1 and start of paragraph 2 stay distinct.
  const endOfP1 = computeCaretTextAnchor(staticContainer, {
    node: staticP1Tail as unknown as Node,
    offset: 10,
  });
  const startOfP2 = computeCaretTextAnchor(staticContainer, {
    node: staticP2Text as unknown as Node,
    offset: 0,
  });
  assert.equal(resolveCaretTextAnchor(pmContainer, endOfP1).node, pmP1Tail);
  assert.equal(resolveCaretTextAnchor(pmContainer, endOfP1).offset, 10);
  assert.equal(resolveCaretTextAnchor(pmContainer, startOfP2).node, pmP2Text);
  assert.equal(resolveCaretTextAnchor(pmContainer, startOfP2).offset, 0);

  // Heading (<h2>) maps cleanly to ProseMirror (<div class="ProseMirror"><p>...</p></div>).
  const staticHeadingText = makeText("Welcome to the Summit");
  const staticHeading = makeEl("h2", [
    staticHeadingText,
  ]) as unknown as HTMLElement;
  const pmHeadingText = makeText("Welcome to the Summit");
  const pmHeading = makeEl("div", [
    makeEl("p", [pmHeadingText]),
  ]) as unknown as HTMLElement;

  const headingAnchor = computeCaretTextAnchor(staticHeading, {
    node: staticHeadingText as unknown as Node,
    offset: 7,
  });
  const resolvedHeading = resolveCaretTextAnchor(pmHeading, headingAnchor);
  assert.equal(resolvedHeading.node, pmHeadingText);
  assert.equal(resolvedHeading.offset, 7);

  // Empty paragraph resolves safely to the paragraph element at offset 0.
  const emptyP = makeEl("p", []);
  const emptyPm = makeEl("div", [emptyP]) as unknown as HTMLElement;
  const resolvedEmpty = resolveCaretTextAnchor(emptyPm, {
    blockIndex: 0,
    offsetInBlock: 3,
    flatOffset: 3,
  });
  assert.equal(resolvedEmpty.node, emptyP);
  assert.equal(resolvedEmpty.offset, 0);
});

test("syncWarningsToggle inserts next to dark mode toggle idempotently and defaults off", () => {
  type FakeEl = {
    tagName: string;
    className: string;
    type?: string;
    title?: string;
    innerHTML: string;
    attrs: Record<string, string>;
    children: FakeEl[];
    nextSibling: FakeEl | null;
    setAttribute(name: string, value: string): void;
    getAttribute(name: string): string | null;
    appendChild(child: FakeEl): FakeEl;
    insertBefore(child: FakeEl, ref: FakeEl | null): FakeEl;
    querySelector(selector: string): FakeEl | null;
  };

  const linkSiblings = (parent: FakeEl) => {
    for (let i = 0; i < parent.children.length; i++) {
      parent.children[i].nextSibling = parent.children[i + 1] ?? null;
    }
  };

  const makeEl = (tagName: string, className = ""): FakeEl => ({
    tagName,
    className,
    innerHTML: "",
    attrs: {},
    children: [],
    nextSibling: null,
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
    getAttribute(name) {
      return name in this.attrs ? this.attrs[name] : null;
    },
    appendChild(child) {
      this.children.push(child);
      linkSiblings(this);
      return child;
    },
    insertBefore(child, ref) {
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      linkSiblings(this);
      return child;
    },
    querySelector(selector) {
      if (selector === ":scope > .fm-warnings-toggle") {
        return (
          this.children.find((c) => c.className === "fm-warnings-toggle") ??
          null
        );
      }
      if (selector === ":scope > .tpl-dark-mode-toggle") {
        return (
          this.children.find((c) => c.className === "tpl-dark-mode-toggle") ??
          null
        );
      }
      return null;
    },
  });

  const headerCenter = makeEl("div", "tpl-header-center");
  const viewportToggle = makeEl("div", "tpl-viewport-toggle");
  const darkModeToggle = makeEl("button", "tpl-dark-mode-toggle");
  const previewToggle = makeEl("button", "tpl-preview-toggle");
  headerCenter.appendChild(viewportToggle);
  headerCenter.appendChild(darkModeToggle);
  headerCenter.appendChild(previewToggle);

  const fakeRoot = {
    querySelector(selector: string) {
      assert.equal(selector, ".tpl-header-center");
      return headerCenter;
    },
  } as unknown as ParentNode;
  const fakeDoc = {
    createElement: (tag: string) => makeEl(tag),
  } as unknown as Document;

  syncWarningsToggle(fakeRoot, false, fakeDoc);
  syncWarningsToggle(fakeRoot, false, fakeDoc);

  assert.equal(headerCenter.children.length, 4);
  const toggle = headerCenter.children[2];
  assert.equal(toggle.tagName, "button");
  assert.equal(toggle.type, "button");
  assert.equal(toggle.className, "fm-warnings-toggle");
  assert.equal(toggle.getAttribute("data-testid"), "fm-warnings-toggle");
  assert.equal(toggle.getAttribute("aria-pressed"), "false");
  assert.match(toggle.getAttribute("aria-label") ?? "", /^Show /);
  assert.equal(headerCenter.children[1], darkModeToggle);
  assert.equal(headerCenter.children[3], previewToggle);

  syncWarningsToggle(fakeRoot, true, fakeDoc);
  assert.equal(headerCenter.children.length, 4);
  assert.equal(toggle.getAttribute("aria-pressed"), "true");
  assert.match(toggle.getAttribute("aria-label") ?? "", /^Hide /);
});
