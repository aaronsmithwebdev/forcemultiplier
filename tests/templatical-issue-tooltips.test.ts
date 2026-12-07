import test from "node:test";
import assert from "node:assert/strict";
import type { LintIssue } from "@templatical/quality";
import {
  issueMessagesByBlock,
  syncSectionTabs,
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
