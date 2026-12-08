import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  createDefaultTemplateContent,
  createParagraphBlock,
  createSectionBlock,
  type TemplateContent,
} from "@templatical/types";
import { EditorUndoStack, isTextInputTarget } from "../lib/editor-history";
import {
  AUTO_REVISION_WINDOW_MS,
  recordContentRevision,
  shouldCoalesceAutomaticRevision,
  type RevisionMetadata,
} from "../lib/editor-revisions";
import {
  createSaveSerializer,
  syncHistoryControls,
  syncSavedIndicator,
} from "../components/templatical-editor";
import { db } from "../lib/db";
import { saveCampaign, restoreCampaignVersion } from "../lib/campaigns";

function sampleContent(text: string): TemplateContent {
  const content = createDefaultTemplateContent();
  content.blocks = [
    createSectionBlock({
      id: "sec-1",
      children: [
        [createParagraphBlock({ id: "p-1", content: `<p>${text}</p>` })],
      ],
    }),
  ];
  return content;
}

function paragraphText(content: TemplateContent | null): string | null {
  if (!content) return null;
  const sec = content.blocks[0];
  if (!sec || sec.type !== "section") return null;
  const p = sec.children[0]?.[0];
  return p && p.type === "paragraph" ? p.content : null;
}

function mock(t: TestContext, target: any, key: string, fn: any) {
  const original = target[key];
  const replacement = t.mock.fn(fn);
  target[key] = replacement;
  t.after(() => {
    target[key] = original;
  });
  return replacement;
}

test("EditorUndoStack deduplicates, coalesces rapid typing, undoes/redoes, and survives seedIfEmpty", () => {
  const stack = new EditorUndoStack<TemplateContent>({
    maxSize: 3,
    coalesceWindowMs: 500,
  });
  const initial = sampleContent("Initial");
  stack.seedIfEmpty(initial);
  assert.equal(stack.canUndo, false);
  assert.equal(stack.canRedo, false);

  // Duplicate snapshot is a no-op.
  assert.equal(stack.record(sampleContent("Initial"), { now: 1000 }), false);
  assert.equal(stack.undoCount, 0);

  // Rapid edits with the same coalesceKey collapse into one undo step.
  assert.equal(
    stack.record(sampleContent("H"), { coalesceKey: "text:p-1", now: 1000 }),
    true,
  );
  assert.equal(
    stack.record(sampleContent("He"), { coalesceKey: "text:p-1", now: 1200 }),
    true,
  );
  assert.equal(
    stack.record(sampleContent("Hello"), {
      coalesceKey: "text:p-1",
      now: 1450,
    }),
    true,
  );
  assert.equal(stack.undoCount, 1);

  // After the coalesce window elapses, a new step is created.
  assert.equal(
    stack.record(sampleContent("Hello world"), {
      coalesceKey: "text:p-1",
      now: 2100,
    }),
    true,
  );
  assert.equal(stack.undoCount, 2);

  // Preserved stack is NOT reset by seedIfEmpty (e.g., campaign footer remount).
  stack.seedIfEmpty(sampleContent("Ignored"));
  assert.equal(stack.undoCount, 2);

  // Undo & redo walk states accurately.
  assert.equal(paragraphText(stack.undo()), "<p>Hello</p>");
  assert.equal(stack.canRedo, true);
  assert.equal(paragraphText(stack.undo()), "<p>Initial</p>");
  assert.equal(stack.canUndo, false);
  assert.equal(paragraphText(stack.redo()), "<p>Hello</p>");

  // Recording a new edit clears future redo entries and enforces maxSize.
  stack.record(sampleContent("Branch 1"), { now: 3000 });
  assert.equal(stack.canRedo, false);
  stack.record(sampleContent("Branch 2"), { now: 4000 });
  stack.record(sampleContent("Branch 3"), { now: 5000 });
  assert.equal(stack.undoCount, 3);
});

test("EditorUndoStack syncs with native text undo instead of pushing a backwards duplicate", () => {
  const stack = new EditorUndoStack<TemplateContent>();
  stack.reset(sampleContent("Start"));
  stack.record(sampleContent("Startabc"), {
    coalesceKey: "text:p-1",
    now: 1000,
  });
  assert.equal(stack.undoCount, 1);

  // Native TipTap Cmd+Z reverts back to "Start".
  assert.equal(
    stack.record(sampleContent("Start"), { nativeUndo: true, now: 1200 }),
    true,
  );
  assert.equal(stack.undoCount, 0);
  assert.equal(stack.redoCount, 1);
  assert.equal(paragraphText(stack.redo()), "<p>Startabc</p>");
});

test("isTextInputTarget treats editable text fields as native undo targets and sidebar controls as canvas targets", () => {
  assert.equal(
    isTextInputTarget({
      composedPath: () => [
        { isContentEditable: true } as unknown as EventTarget,
      ],
    }),
    true,
  );
  assert.equal(
    isTextInputTarget({
      composedPath: () => [{ tagName: "TEXTAREA" } as unknown as EventTarget],
    }),
    true,
  );
  assert.equal(
    isTextInputTarget({
      composedPath: () => [
        { tagName: "INPUT", type: "text" } as unknown as EventTarget,
      ],
    }),
    true,
  );
  for (const node of [
    { tagName: "SELECT" },
    { tagName: "BUTTON" },
    { tagName: "INPUT", type: "range" },
    { tagName: "INPUT", type: "color" },
    { tagName: "INPUT", type: "checkbox" },
    { tagName: "DIV" },
  ]) {
    assert.equal(
      isTextInputTarget({
        composedPath: () => [node as unknown as EventTarget],
      }),
      false,
    );
  }
});

test("createSaveSerializer serializes overlapping saves and flushes only when still dirty", async () => {
  const order: string[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const serializer = createSaveSerializer(async (label: string) => {
    order.push(`start:${label}`);
    if (label === "first") await firstGate;
    order.push(`end:${label}`);
    return label;
  });

  const p1 = serializer.save("first");
  assert.equal(serializer.isBusy(), true);
  const p2 = serializer.save("second");

  let dirty = false;
  let editorSaveCalls = 0;
  const fakeEditor = {
    isDirty: () => dirty,
    save: async () => {
      editorSaveCalls += 1;
      return serializer.save("flush");
    },
  } as any;

  const flushPromise = serializer.flush(fakeEditor);
  releaseFirst();
  await Promise.all([p1, p2, flushPromise]);
  assert.equal(serializer.isBusy(), false);
  assert.deepEqual(order, [
    "start:first",
    "end:first",
    "start:second",
    "end:second",
  ]);
  assert.equal(editorSaveCalls, 0);

  dirty = true;
  await serializer.flush(fakeEditor);
  assert.equal(editorSaveCalls, 1);
  assert.deepEqual(order.slice(-2), ["start:flush", "end:flush"]);
});

test("syncHistoryControls injects accessible Undo/Redo buttons idempotently and updates disabled state", () => {
  type FakeEl = {
    tagName: string;
    className: string;
    type?: string;
    title?: string;
    disabled?: boolean;
    innerHTML: string;
    attrs: Record<string, string>;
    children: FakeEl[];
    setAttribute(name: string, value: string): void;
    appendChild(child: FakeEl): FakeEl;
    querySelector(selector: string): FakeEl | null;
  };
  const makeEl = (tagName: string): FakeEl => ({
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
      if (selector === ":scope > .fm-history-controls") {
        return (
          this.children.find((c) => c.className === "fm-history-controls") ??
          null
        );
      }
      if (selector === '[data-history-action="undo"]') {
        return (
          this.children.find(
            (c) => c.attrs["data-history-action"] === "undo",
          ) ?? null
        );
      }
      if (selector === '[data-history-action="redo"]') {
        return (
          this.children.find(
            (c) => c.attrs["data-history-action"] === "redo",
          ) ?? null
        );
      }
      return null;
    },
  });

  const headerLeft = makeEl("div");
  const fakeRoot = {
    querySelector(selector: string) {
      return selector === ".tpl-header-left" ? headerLeft : null;
    },
  } as unknown as ParentNode;
  const fakeDoc = {
    createElement: (tag: string) => makeEl(tag),
  } as unknown as Document;

  syncHistoryControls(
    fakeRoot,
    { canUndo: false, canRedo: false, isMac: true },
    fakeDoc,
  );
  syncHistoryControls(
    fakeRoot,
    { canUndo: true, canRedo: false, isMac: true },
    fakeDoc,
  );

  assert.equal(headerLeft.children.length, 1);
  const group = headerLeft.children[0];
  assert.equal(group.attrs.role, "group");
  const [undoBtn, redoBtn] = group.children;
  assert.equal(undoBtn.attrs["data-testid"], "fm-undo-button");
  assert.equal(undoBtn.title, "Undo (⌘Z)");
  assert.equal(undoBtn.disabled, false);
  assert.equal(redoBtn.attrs["data-testid"], "fm-redo-button");
  assert.equal(redoBtn.title, "Redo (⇧⌘Z)");
  assert.equal(redoBtn.disabled, true);

  // Version preview disables both controls.
  syncHistoryControls(
    fakeRoot,
    { canUndo: true, canRedo: true, disabled: true, isMac: true },
    fakeDoc,
  );
  assert.equal(undoBtn.disabled, true);
  assert.equal(redoBtn.disabled, true);
});

test("syncSavedIndicator injects persistent Saved check idempotently when Save button exists", () => {
  type FakeEl = {
    tagName: string;
    className: string;
    innerHTML: string;
    attrs: Record<string, string>;
    children: FakeEl[];
    firstChild: FakeEl | null;
    setAttribute(name: string, value: string): void;
    insertBefore(child: FakeEl, ref: FakeEl | null): FakeEl;
    remove(): void;
    querySelector(selector: string): FakeEl | null;
  };
  let removed = false;
  const makeEl = (tagName: string): FakeEl => ({
    tagName,
    className: "",
    innerHTML: "",
    attrs: {},
    children: [],
    get firstChild() {
      return this.children[0] ?? null;
    },
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
    insertBefore(child, ref) {
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.unshift(child);
      return child;
    },
    remove() {
      removed = true;
    },
    querySelector(selector) {
      if (selector === ":scope > .fm-saved-indicator") {
        return (
          this.children.find((c) => c.className === "fm-saved-indicator") ??
          null
        );
      }
      if (selector === '[data-testid="template-save"]') {
        return (
          this.children.find(
            (c) => c.attrs["data-testid"] === "template-save",
          ) ?? null
        );
      }
      return null;
    },
  });

  const headerRight = makeEl("div");
  const saveButton = makeEl("button");
  saveButton.setAttribute("data-testid", "template-save");
  headerRight.children.push(saveButton);

  const fakeRoot = {
    querySelector(selector: string) {
      return selector === ".tpl-header-right" ? headerRight : null;
    },
  } as unknown as ParentNode;
  const fakeDoc = {
    createElement: (tag: string) => makeEl(tag),
  } as unknown as Document;

  // Before a save has been shown, nothing is injected.
  syncSavedIndicator(fakeRoot, false, fakeDoc);
  assert.equal(headerRight.children.length, 1);

  // Once Saved has been shown, the persistent indicator is injected idempotently.
  syncSavedIndicator(fakeRoot, true, fakeDoc);
  syncSavedIndicator(fakeRoot, true, fakeDoc);
  assert.equal(headerRight.children.length, 2);
  assert.equal(headerRight.children[0].className, "fm-saved-indicator");
  assert.equal(
    headerRight.children[0].attrs["data-testid"],
    "fm-save-status-saved",
  );
  assert.match(headerRight.children[0].innerHTML, /Saved/);

  // Removing the Save button cleans up the indicator.
  headerRight.children.pop();
  syncSavedIndicator(fakeRoot, true, fakeDoc);
  assert.equal(removed, true);
});

test("recordContentRevision coalesces automatic saves within 5 minutes and preserves baseline/labeled checkpoints", async () => {
  const rows: (RevisionMetadata & { content: unknown })[] = [];
  const store = {
    findLatest: async () => rows[rows.length - 1] ?? null,
    create: async (data: {
      content: unknown;
      createdBy: string;
      automatic: boolean;
      label?: string;
      createdAt?: Date;
    }) => {
      rows.push({
        id: `rev-${rows.length + 1}`,
        automatic: data.automatic,
        label: data.label ?? null,
        createdBy: data.createdBy,
        createdAt: data.createdAt ?? new Date(),
        content: data.content,
      });
    },
    updateContent: async (id: string, content: unknown) => {
      const target = rows.find((r) => r.id === id);
      assert.ok(target);
      target.content = content;
    },
  };

  const t0 = new Date("2026-12-09T10:00:00.000Z");
  // First save on a legacy item with no revisions snapshots "Before edit" + new automatic revision.
  await recordContentRevision(store, {
    previousContent: { v: 0 },
    content: { v: 1 },
    userId: "user-a",
    now: t0,
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].label, "Before edit");
  assert.equal(rows[0].automatic, false);
  assert.deepEqual(rows[0].content, { v: 0 });
  assert.equal(rows[1].automatic, true);
  assert.deepEqual(rows[1].content, { v: 1 });

  // Second save by same user 2 minutes later coalesces into rev-2 (preserving rev-2's createdAt).
  const t1 = new Date(t0.getTime() + 2 * 60 * 1000);
  await recordContentRevision(store, {
    content: { v: 2 },
    userId: "user-a",
    now: t1,
  });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1].content, { v: 2 });
  assert.equal(rows[1].createdAt.getTime(), t0.getTime());

  // Save after the 5-minute window starts a new automatic checkpoint.
  const t2 = new Date(t0.getTime() + AUTO_REVISION_WINDOW_MS + 1000);
  await recordContentRevision(store, {
    content: { v: 3 },
    userId: "user-a",
    now: t2,
  });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[2].content, { v: 3 });

  // Different author within the window starts a new checkpoint.
  await recordContentRevision(store, {
    content: { v: 4 },
    userId: "user-b",
    now: new Date(t2.getTime() + 10_000),
  });
  assert.equal(rows.length, 4);

  // Explicit restore checkpoint is never coalesced and blocks subsequent auto-save from overwriting it.
  const t3 = new Date(t2.getTime() + 20_000);
  await recordContentRevision(store, {
    content: { v: 0 },
    userId: "user-b",
    automatic: false,
    label: "Restored",
    now: t3,
  });
  assert.equal(rows.length, 5);
  assert.equal(rows[4].label, "Restored");
  assert.equal(
    shouldCoalesceAutomaticRevision(rows[4], "user-b", t3.getTime() + 1000),
    false,
  );
});

test("saveCampaign and restoreCampaignVersion record throttled automatic and labeled restore revisions", async (t) => {
  const revisions: any[] = [];
  let currentContent = sampleContent("Original");

  mock(t, db.campaign, "findUnique", async () => ({
    id: "camp-1",
    name: "Launch",
    content: currentContent,
    sourceArchiveId: null,
    preheader: "",
  }));
  mock(t, db, "$transaction", async (fn: any) =>
    fn({
      campaignRevision: {
        findFirst: async () => revisions[revisions.length - 1] ?? null,
        create: async ({ data }: any) => {
          revisions.push({ id: `cr-${revisions.length + 1}`, ...data });
          return revisions[revisions.length - 1];
        },
        update: async ({ where, data }: any) => {
          const row = revisions.find((r) => r.id === where.id);
          Object.assign(row, data);
          return row;
        },
      },
      campaign: {
        update: async ({ data }: any) => {
          currentContent = data.content;
          return { id: "camp-1", ...data };
        },
      },
    }),
  );
  mock(
    t,
    db.campaignRevision,
    "findFirst",
    async ({ where }: any) =>
      revisions.find(
        (r) => r.id === where.id && r.campaignId === where.campaignId,
      ) ?? null,
  );

  const now = new Date("2026-12-09T12:00:00.000Z");
  await saveCampaign("camp-1", { content: sampleContent("Edit 1") }, "user-1", {
    now,
  });
  await saveCampaign("camp-1", { content: sampleContent("Edit 2") }, "user-1", {
    now: new Date(now.getTime() + 30_000),
  });
  // Baseline "Before edit" + 1 coalesced automatic revision.
  assert.equal(revisions.length, 2);
  assert.equal(revisions[0].label, "Before edit");
  assert.equal(paragraphText(revisions[1].content), "<p>Edit 2</p>");

  // Restoring cr-1 creates a non-automatic "Restored" revision.
  await restoreCampaignVersion("camp-1", "cr-1", "user-1");
  assert.equal(revisions.length, 3);
  assert.equal(revisions[2].label, "Restored");
  assert.equal(revisions[2].automatic, false);
  assert.equal(paragraphText(currentContent), "<p>Original</p>");
});
