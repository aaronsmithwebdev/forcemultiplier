"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { ArrowLeft, PanelBottom, Star } from "lucide-react";
import { init, type TemplaticalEditor } from "@templatical/editor";
import type { TemplateContent } from "@templatical/types";
import "@templatical/editor/style.css";
import { api, Badge, Button, Loading, Notice } from "./common";
import { templateMediaProvider } from "./template-media";
import {
  AUTO_SAVE_DEBOUNCE_MS,
  createSaveSerializer,
  customizeTemplaticalEditor,
  type SaveSerializer,
} from "./templatical-editor";
import { TEMPLATICAL_CUSTOM_BLOCKS } from "@/lib/custom-social-icons";

export function FooterEditor({ id }: { id: string }) {
  const router = useRouter();
  const container = useRef<HTMLDivElement>(null);
  const editorRef = useRef<TemplaticalEditor | null>(null);
  const saveSerializerRef = useRef<SaveSerializer<
    [string, Partial<{ name: string; content: TemplateContent }>],
    unknown
  > | null>(null);
  const [loading, setLoading] = useState(true);
  const [leaving, setLeaving] = useState(false);
  const [isDefault, setIsDefault] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!container.current) return;
    let cancelled = false;
    let editor: TemplaticalEditor | null = null;
    let stopIssueTooltips = () => {};
    const saveSerializer = createSaveSerializer(
      async (
        footerId: string,
        patch: Partial<{ name: string; content: TemplateContent }>,
      ) => {
        if (patch.content && patch.content.blocks.length === 0) {
          throw new Error("Add at least one block to save this footer.");
        }
        return api(`footers/${footerId}`, "PATCH", patch);
      },
    );
    saveSerializerRef.current = saveSerializer;

    async function mount() {
      try {
        if (cancelled || !container.current) return;
        const instance = await init({
          container: container.current,
          branding: false,
          media: templateMediaProvider(),
          customBlocks: TEMPLATICAL_CUSTOM_BLOCKS,
          changeDebounce: AUTO_SAVE_DEBOUNCE_MS,
          lint: {},
          htmlBlockPreview: true,
          templateSettings: { fields: false },
          templates: {
            load: async (footerId) => {
              const footer = await api(`footers/${footerId}`);
              if (!cancelled) setIsDefault(footer.isDefault);
              return footer;
            },
            create: false,
            save: saveSerializer.save,
            autoSave: true,
            onSaved: () => setError(""),
          },
          onError: (cause) => setError(cause.message),
        });
        if (cancelled) {
          instance.unmount();
          return;
        }
        editor = instance;
        editorRef.current = instance;
        await editor.load(id);
        if (cancelled || !container.current) {
          instance.unmount();
          return;
        }
        stopIssueTooltips = customizeTemplaticalEditor(
          container.current,
          instance,
        );
        setLoading(false);
      } catch (cause) {
        if (!cancelled) {
          setError((cause as Error).message);
          setLoading(false);
        }
      }
    }

    void mount();
    return () => {
      cancelled = true;
      editorRef.current = null;
      if (saveSerializerRef.current === saveSerializer) {
        saveSerializerRef.current = null;
      }
      stopIssueTooltips();
      editor?.unmount();
    };
  }, [id]);

  function handleBackClick(event: MouseEvent<HTMLAnchorElement>) {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    const needsFlush =
      Boolean(editorRef.current?.isDirty()) ||
      Boolean(saveSerializerRef.current?.isBusy());
    if (!needsFlush) return;
    event.preventDefault();
    if (leaving) return;
    setLeaving(true);
    setError("");
    const pending = saveSerializerRef.current
      ? saveSerializerRef.current.flush(editorRef.current)
      : editorRef.current?.save();
    void Promise.resolve(pending)
      .then(() => {
        router.push("/footers");
      })
      .catch((cause) => {
        setError((cause as Error).message);
        setLeaving(false);
      });
  }

  async function makeDefault() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api(`footers/${id}`, "PATCH", { isDefault: true });
      setIsDefault(true);
      setMessage("This is now the default footer for new campaigns.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="template-editor-page">
      <div className="template-editor-toolbar">
        <Link href="/footers" className="back-link" onClick={handleBackClick}>
          <ArrowLeft size={15} /> Footer library
        </Link>
        <div className="footer-editor-actions">
          <span>
            <PanelBottom size={15} /> Changes auto-save · Use{" "}
            <code>{"{{unsubscribe_url}}"}</code> as the link URL for Manage
            preferences or Unsubscribe.
          </span>
          {isDefault === true ? (
            <Badge tone="green">Default for new campaigns</Badge>
          ) : isDefault === false ? (
            <Button variant="secondary" busy={busy} onClick={makeDefault}>
              <Star size={15} /> Make default
            </Button>
          ) : null}
        </div>
      </div>
      <Notice message={error} />
      <Notice message={message} success />
      <div className="template-editor-frame">
        {loading && <Loading />}
        <div ref={container} className="templatical-container" />
      </div>
    </div>
  );
}
