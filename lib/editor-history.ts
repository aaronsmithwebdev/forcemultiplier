import type { TemplateContent } from "@templatical/types";

type Snapshot<T> = {
  content: T;
  serialized: string;
};

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "submit",
  "reset",
  "checkbox",
  "radio",
  "range",
  "color",
  "file",
  "hidden",
  "image",
]);

function cloneContent<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function isTextInputTarget(event: {
  composedPath?: () => EventTarget[];
  target?: EventTarget | null;
}): boolean {
  const path =
    typeof event.composedPath === "function"
      ? event.composedPath()
      : event.target
        ? [event.target]
        : [];
  for (const node of path) {
    if (!node || typeof node !== "object") continue;
    const el = node as {
      isContentEditable?: boolean;
      tagName?: string;
      type?: string;
    };
    if (el.isContentEditable) return true;
    const tag = el.tagName?.toUpperCase();
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
      const inputType = (el.type ?? "text").toLowerCase();
      if (!NON_TEXT_INPUT_TYPES.has(inputType)) return true;
    }
  }
  return false;
}

export class EditorUndoStack<T = TemplateContent> {
  private readonly maxSize: number;
  private readonly coalesceWindowMs: number;
  private past: Snapshot<T>[] = [];
  private present: Snapshot<T> | null = null;
  private future: Snapshot<T>[] = [];
  private coalesceKey: string | null = null;
  private lastRecordAt = 0;

  constructor(options?: { maxSize?: number; coalesceWindowMs?: number }) {
    this.maxSize = options?.maxSize ?? 100;
    this.coalesceWindowMs = options?.coalesceWindowMs ?? 500;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  get undoCount(): number {
    return this.past.length;
  }

  get redoCount(): number {
    return this.future.length;
  }

  get hasBaseline(): boolean {
    return this.present !== null;
  }

  get currentSerialized(): string | null {
    return this.present?.serialized ?? null;
  }

  reset(content: T): void {
    const serialized = JSON.stringify(content);
    this.past = [];
    this.future = [];
    this.present = { content: cloneContent(content), serialized };
    this.coalesceKey = null;
    this.lastRecordAt = 0;
  }

  seedIfEmpty(content: T): void {
    if (!this.present) this.reset(content);
  }

  syncCurrent(content: T): void {
    const serialized = JSON.stringify(content);
    this.present = { content: cloneContent(content), serialized };
  }

  record(
    content: T,
    options?: {
      coalesceKey?: string | null;
      now?: number;
      nativeUndo?: boolean;
    },
  ): boolean {
    const serialized = JSON.stringify(content);
    if (!this.present) {
      this.present = { content: cloneContent(content), serialized };
      return false;
    }
    if (serialized === this.present.serialized) return false;

    const now = options?.now ?? Date.now();
    if (options?.nativeUndo) {
      const previous = this.past[this.past.length - 1];
      if (previous && previous.serialized === serialized) {
        this.future.push(this.present);
        this.present = this.past.pop()!;
        this.coalesceKey = null;
        this.lastRecordAt = now;
        return true;
      }
      this.present = { content: cloneContent(content), serialized };
      this.coalesceKey = null;
      this.lastRecordAt = now;
      return true;
    }

    const key = options?.coalesceKey ?? null;
    if (
      key &&
      key === this.coalesceKey &&
      this.past.length > 0 &&
      now - this.lastRecordAt <= this.coalesceWindowMs
    ) {
      this.present = { content: cloneContent(content), serialized };
      this.future = [];
      this.lastRecordAt = now;
      return true;
    }

    this.past.push(this.present);
    if (this.past.length > this.maxSize) {
      this.past.splice(0, this.past.length - this.maxSize);
    }
    this.present = { content: cloneContent(content), serialized };
    this.future = [];
    this.coalesceKey = key;
    this.lastRecordAt = now;
    return true;
  }

  undo(): T | null {
    if (!this.present || this.past.length === 0) return null;
    this.coalesceKey = null;
    this.future.push(this.present);
    this.present = this.past.pop()!;
    return cloneContent(this.present.content);
  }

  redo(): T | null {
    if (!this.present || this.future.length === 0) return null;
    this.coalesceKey = null;
    this.past.push(this.present);
    if (this.past.length > this.maxSize) {
      this.past.splice(0, this.past.length - this.maxSize);
    }
    this.present = this.future.pop()!;
    return cloneContent(this.present.content);
  }
}
