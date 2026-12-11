"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Braces, X } from "lucide-react";
import type { MergeTag, MergeTagRequestContext } from "@templatical/types";
import {
  DEFAULT_CONTACT_MERGE_TAG_FALLBACKS,
  DELIVERY_MERGE_FIELDS,
  formatContactMergeTag,
  parseContactMergeTag,
  validateMergeTagFallback,
} from "@/lib/template-merge-tags";
import { Button } from "./common";

type PickerRequest = {
  tags: MergeTag[];
  context?: MergeTagRequestContext;
  initialToken?: string;
  resolve: (tag: MergeTag | null) => void;
};

export function useMergeTagPicker() {
  const [request, setRequest] = useState<PickerRequest | null>(null);
  const lastClickedTokenRef = useRef<string>("");

  const bindContainer = useCallback((container: HTMLElement) => {
    const root = container.shadowRoot ?? container;
    let pendingObserver: MutationObserver | null = null;
    let pendingTimer: ReturnType<typeof setTimeout> | undefined;

    const clearPending = () => {
      pendingObserver?.disconnect();
      pendingObserver = null;
      clearTimeout(pendingTimer);
      pendingTimer = undefined;
    };

    const readToken = (element: Element | null) => {
      const pill = element?.closest<HTMLElement>(
        "[data-merge-tag], [data-tooltip]",
      );
      if (!pill) return "";
      const token =
        pill.getAttribute("data-merge-tag") ||
        pill.getAttribute("data-tooltip") ||
        "";
      return token.startsWith("{{") ? token : "";
    };

    const captureToken = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      const token = readToken(event.target);
      if (token) lastClickedTokenRef.current = token;
    };

    // ponytail: Templatical's atom NodeView doesn't stop mousedown, so ProseMirror can swallow the first click.
    const onMouseDown = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      const node = event.target.closest<HTMLElement>(".tpl-merge-tag-node");
      if (
        !node ||
        event.target.closest(".tpl-merge-tag-delete") ||
        event.target.closest("input")
      )
        return;
      const button = node.querySelector<HTMLElement>('[role="button"]');
      const token = readToken(button || event.target);
      if (token) lastClickedTokenRef.current = token;
      event.preventDefault();
      event.stopPropagation();
    };

    // Single-clicking a merge tag pill in an unedited text block enters edit mode and opens the picker.
    const onClick = (event: Event) => {
      if (!(event.target instanceof Element)) return;

      const node = event.target.closest<HTMLElement>(".tpl-merge-tag-node");
      if (node) {
        if (
          event.target.closest(".tpl-merge-tag-delete") ||
          event.target.closest("input") ||
          event.target.closest('[role="button"]')
        )
          return;
        const button = node.querySelector<HTMLElement>('[role="button"]');
        if (button) {
          const token = readToken(button);
          if (token) lastClickedTokenRef.current = token;
          event.preventDefault();
          event.stopPropagation();
          button.click();
        }
        return;
      }

      const staticPill = event.target.closest<HTMLElement>(
        ".tpl-text-content span[data-merge-tag]",
      );
      if (!staticPill) return;
      const block = staticPill.closest<HTMLElement>(
        ".tpl-block[data-block-id]",
      );
      if (!block) return;
      const staticPills = [
        ...block.querySelectorAll<HTMLElement>(
          ".tpl-text-content span[data-merge-tag]",
        ),
      ];
      const pillIndex = staticPills.indexOf(staticPill);
      if (pillIndex < 0) return;
      const token = readToken(staticPill);
      if (token) lastClickedTokenRef.current = token;

      clearPending();
      const tryOpen = () => {
        const buttons = block.querySelectorAll<HTMLElement>(
          '.tpl-merge-tag-node [role="button"]',
        );
        const targetButton = buttons[pillIndex];
        if (!targetButton) return false;
        clearPending();
        if (token) lastClickedTokenRef.current = token;
        targetButton.click();
        return true;
      };

      pendingObserver = new MutationObserver(() => {
        tryOpen();
      });
      pendingObserver.observe(block, { childList: true, subtree: true });
      pendingTimer = setTimeout(clearPending, 1500);

      (staticPill.closest(".tpl-text-content") ?? staticPill).dispatchEvent(
        new MouseEvent("dblclick", { bubbles: true, cancelable: true }),
      );
      tryOpen();
    };

    root.addEventListener("pointerdown", captureToken, true);
    root.addEventListener("keydown", captureToken, true);
    root.addEventListener("mousedown", onMouseDown, true);
    root.addEventListener("click", onClick, true);
    return () => {
      clearPending();
      root.removeEventListener("pointerdown", captureToken, true);
      root.removeEventListener("keydown", captureToken, true);
      root.removeEventListener("mousedown", onMouseDown, true);
      root.removeEventListener("click", onClick, true);
    };
  }, []);

  const requestTag = useCallback(
    (tags: MergeTag[], context?: MergeTagRequestContext) => {
      const initialToken =
        context?.current?.value ||
        (context?.reason === "edit" ? lastClickedTokenRef.current : "");
      lastClickedTokenRef.current = "";
      return new Promise<MergeTag | null>((resolve) => {
        setRequest({ tags, context, initialToken, resolve });
      });
    },
    [],
  );

  const close = useCallback((result: MergeTag | null) => {
    setRequest((current) => {
      current?.resolve(result);
      return null;
    });
  }, []);

  return { request, bindContainer, requestTag, close };
}

export function MergeTagPickerModal({
  request,
  onClose,
}: {
  request: PickerRequest | null;
  onClose: (tag: MergeTag | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [selectedValue, setSelectedValue] = useState("");
  const [fallback, setFallback] = useState("");

  useEffect(() => {
    if (!request) return;
    setQuery("");
    const parsed = request.initialToken
      ? parseContactMergeTag(request.initialToken)
      : null;
    if (parsed) {
      const baseValue = `{{contact.${parsed.field}}}`;
      const match = request.tags.find((tag) => tag.value === baseValue);
      setSelectedValue(match ? match.value : request.tags[0]?.value || "");
      setFallback(parsed.hasFallback ? (parsed.fallback ?? "") : "");
    } else if (request.initialToken) {
      const match = request.tags.find(
        (tag) => tag.value === request.initialToken,
      );
      setSelectedValue(match ? match.value : request.tags[0]?.value || "");
      setFallback("");
    } else {
      setSelectedValue(request.tags[0]?.value || "");
      setFallback("");
    }
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [request, onClose]);

  const filtered = useMemo(() => {
    if (!request) return [];
    const q = query.trim().toLowerCase();
    if (!q) return request.tags;
    return request.tags.filter(
      (tag) =>
        tag.label.toLowerCase().includes(q) ||
        tag.value.toLowerCase().includes(q) ||
        (tag.group || "").toLowerCase().includes(q) ||
        (tag.description || "").toLowerCase().includes(q),
    );
  }, [request, query]);

  const grouped = useMemo(() => {
    const groups = new Map<string, MergeTag[]>();
    for (const tag of filtered) {
      const name = tag.group || "Merge tags";
      const list = groups.get(name) ?? [];
      list.push(tag);
      groups.set(name, list);
    }
    return [...groups.entries()];
  }, [filtered]);

  if (!request) return null;

  const selectedTag =
    request.tags.find((tag) => tag.value === selectedValue) ||
    filtered[0] ||
    null;
  const parsedSelected = selectedTag
    ? parseContactMergeTag(selectedTag.value)
    : null;
  const selectedField = parsedSelected?.field ?? null;
  const supportsFallback = selectedField !== null;
  const trimmedFallback = fallback.trim();
  const fallbackError =
    supportsFallback && trimmedFallback
      ? validateMergeTagFallback(trimmedFallback)
      : null;
  const defaultFallback = selectedField
    ? DEFAULT_CONTACT_MERGE_TAG_FALLBACKS[selectedField]
    : undefined;
  const deliveryReady =
    !selectedField || DELIVERY_MERGE_FIELDS.has(selectedField);

  const previewToken = selectedTag
    ? supportsFallback && trimmedFallback
      ? formatContactMergeTag(selectedField, trimmedFallback)
      : selectedTag.value
    : "";

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedTag || fallbackError) return;
    if (supportsFallback && trimmedFallback) {
      onClose({
        ...selectedTag,
        label: `${selectedTag.label} | ${trimmedFallback}`,
        value: formatContactMergeTag(selectedField, trimmedFallback),
      });
      return;
    }
    onClose(selectedTag);
  }

  return (
    <div
      className="modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose(null);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="merge-tag-picker-title"
        className="modal merge-tag-modal"
      >
        <div className="modal-header">
          <div>
            <h2 id="merge-tag-picker-title">
              {request.context?.reason === "edit"
                ? "Edit merge tag"
                : "Insert merge tag"}
            </h2>
            <p>
              Choose a field and optional fallback text shown when the field is
              blank.
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close merge tag picker"
            onClick={() => onClose(null)}
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={submit}>
          <label htmlFor="merge-tag-search">Field</label>
          <input
            id="merge-tag-search"
            type="search"
            className="modal-list-search"
            placeholder="Search fields (e.g. First Name, Event)…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            autoFocus
          />

          <div
            className="destination-list-picker merge-tag-list"
            role="radiogroup"
            aria-label="Available merge tags"
          >
            {grouped.length === 0 ? (
              <p className="merge-tag-empty">No matching fields.</p>
            ) : (
              grouped.map(([group, items]) => (
                <div key={group} className="merge-tag-group">
                  <div className="merge-tag-group-title">{group}</div>
                  {items.map((tag) => {
                    const checked = selectedTag?.value === tag.value;
                    return (
                      <label
                        key={tag.value}
                        className={checked ? "selected" : undefined}
                      >
                        <input
                          type="radio"
                          name="merge-tag-field"
                          value={tag.value}
                          checked={checked}
                          onChange={() => setSelectedValue(tag.value)}
                        />
                        <span className="merge-tag-option-body">
                          <strong>{tag.label}</strong>
                          <small>{tag.value}</small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          {supportsFallback && (
            <div className="merge-tag-fallback-field">
              <label htmlFor="merge-tag-fallback">
                Fallback text (optional)
              </label>
              <input
                id="merge-tag-fallback"
                type="text"
                maxLength={80}
                placeholder={
                  defaultFallback
                    ? `Leave blank to use "${defaultFallback}" (e.g. friend, supporter)`
                    : "Optional text shown when blank"
                }
                value={fallback}
                onChange={(event) => setFallback(event.target.value)}
              />
              {fallbackError ? (
                <p className="merge-tag-error" role="alert">
                  {fallbackError}
                </p>
              ) : (
                <p className="merge-tag-hint">
                  {defaultFallback
                    ? `Used when ${selectedTag?.label} is empty. Leave blank to fall back to "${defaultFallback}".`
                    : `Used when ${selectedTag?.label} is empty. Leave blank to output nothing.`}
                </p>
              )}
              {!deliveryReady && (
                <p className="merge-tag-warning">
                  Note: Only First Name, Last Name, Email, and Funraisin fields
                  are currently populated during campaign sends.
                </p>
              )}
            </div>
          )}

          {previewToken && (
            <div className="merge-tag-preview">
              <code>{previewToken}</code>
              {supportsFallback && (
                <span>
                  If blank:{" "}
                  <strong>
                    {trimmedFallback
                      ? `"${trimmedFallback}"`
                      : defaultFallback
                        ? `"${defaultFallback}"`
                        : "(empty)"}
                  </strong>
                </span>
              )}
            </div>
          )}

          <div className="merge-tag-modal-actions">
            <Button
              type="button"
              variant="secondary"
              onClick={() => onClose(null)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!selectedTag || Boolean(fallbackError)}
            >
              {request.context?.reason === "edit"
                ? "Update merge tag"
                : "Insert merge tag"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function MergeTagHelp() {
  return (
    <details className="merge-tag-help">
      <summary>
        <Braces size={14} aria-hidden="true" />
        <span>
          <strong>Merge tags &amp; fallbacks:</strong> Click{" "}
          <strong>Merge tag</strong> in the text toolbar (or click any tag) to
          set fallback text, or type{" "}
          <code>{"{{contact.FirstName|friend}}"}</code>
        </span>
      </summary>
      <div className="merge-tag-help-body">
        <ul>
          <li>
            <strong>Using the picker:</strong> Select a text block, click{" "}
            <strong>Merge tag</strong> in the toolbar (or click an existing
            merge tag pill to edit it), pick a field such as{" "}
            <strong>First Name</strong>, and enter your{" "}
            <strong>Fallback text</strong> (e.g. <code>friend</code> or{" "}
            <code>supporter</code>).
          </li>
          <li>
            <strong>Typing directly:</strong> Type <code>{"{{"}</code> for
            autocomplete, or write <code>{"{{contact.FirstName|friend}}"}</code>{" "}
            (Liquid <code>{'{{contact.FirstName | default: "friend"}}'}</code>{" "}
            is also supported).
          </li>
          <li>
            <strong>Default fallback:</strong>{" "}
            <code>{"{{contact.FirstName}}"}</code> without a custom fallback
            automatically falls back to <code>there</code> (so{" "}
            <code>Hello {"{{contact.FirstName}}"},</code> becomes{" "}
            <code>Hello there,</code>). Other fields default to blank unless you
            enter a fallback.
          </li>
          <li>
            <strong>Campaign greetings:</strong> Email campaigns use a fallback
            word rather than <code>IF/ELSE</code> blocks — include a fallback
            word (such as <code>there</code> or <code>friend</code>) and check{" "}
            <strong>Select audience → Preview</strong> before sending.
          </li>
        </ul>
      </div>
    </details>
  );
}
