"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { ArrowLeft, Braces } from "lucide-react";
import { templateMediaProvider } from "./template-media";
import { init, type TemplaticalEditor } from "@templatical/editor";
import type { MergeTag, TemplateContent } from "@templatical/types";
import "@templatical/editor/style.css";
import { api, Loading, Notice } from "./common";
import {
  AUTO_SAVE_DEBOUNCE_MS,
  createSaveSerializer,
  customizeTemplaticalEditor,
  type SaveSerializer,
} from "./templatical-editor";
import { TEMPLATICAL_CUSTOM_BLOCKS } from "@/lib/custom-social-icons";
import {
  MergeTagHelp,
  MergeTagPickerModal,
  useMergeTagPicker,
} from "./merge-tag-picker";

export function TemplateEditor({ id }: { id: string }) {
  const router = useRouter();
  const container = useRef<HTMLDivElement>(null);
  const editorRef = useRef<TemplaticalEditor | null>(null);
  const saveSerializerRef = useRef<SaveSerializer<
    [string, Partial<{ name: string; content: TemplateContent }>],
    unknown
  > | null>(null);
  const [loading, setLoading] = useState(true);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState("");
  const {
    request: mergeTagRequest,
    bindContainer: bindMergeTagContainer,
    requestTag: requestMergeTag,
    close: closeMergeTagPicker,
  } = useMergeTagPicker();

  useEffect(() => {
    if (!container.current) return;
    let cancelled = false;
    let editor: TemplaticalEditor | null = null;
    let stopIssueTooltips = () => {};
    let stopMergeTagCapture = () => {};
    const saveSerializer = createSaveSerializer(
      (
        templateId: string,
        patch: Partial<{ name: string; content: TemplateContent }>,
      ) => api(`templates/${templateId}`, "PATCH", patch),
    );
    saveSerializerRef.current = saveSerializer;

    async function mount() {
      try {
        const tags: MergeTag[] = await api("templates/merge-tags");
        if (cancelled || !container.current) return;
        const templates = {
          load: (templateId: string) => api(`templates/${templateId}`),
          create: (input: { name?: string; content: TemplateContent }) =>
            api("templates", "POST", input),
          save: saveSerializer.save,
          autoSave: true,
          onSaved: () => setError(""),
        };
        const instance = await init({
          container: container.current,
          mergeTags: {
            syntax: "liquid",
            tags,
            onRequest: (context) => requestMergeTag(tags, context),
          },
          media: templateMediaProvider(),
          customBlocks: TEMPLATICAL_CUSTOM_BLOCKS,
          changeDebounce: AUTO_SAVE_DEBOUNCE_MS,
          lint: {},
          htmlBlockPreview: true,
          templates,
          versionHistory: {
            list: (templateId) => api(`templates/${templateId}/versions`),
            get: async (templateId, versionId) =>
              (await api(`templates/${templateId}/versions/${versionId}`))
                .content,
            create: false,
            restore: (templateId, versionId) =>
              api(
                `templates/${templateId}/versions/${versionId}/restore`,
                "POST",
              ),
            onRestored: () => setError(""),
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
        stopMergeTagCapture = bindMergeTagContainer(container.current);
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
      stopMergeTagCapture();
      closeMergeTagPicker(null);
      editor?.unmount();
    };
  }, [bindMergeTagContainer, closeMergeTagPicker, id, requestMergeTag]);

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
        router.push("/templates");
      })
      .catch((cause) => {
        setError((cause as Error).message);
        setLeaving(false);
      });
  }

  return (
    <div className="template-editor-page">
      <div className="template-editor-toolbar">
        <Link href="/templates" className="back-link" onClick={handleBackClick}>
          <ArrowLeft size={15} /> Template library
        </Link>
        <span>
          <Braces size={15} /> Changes auto-save · Type <code>{"{{"}</code> to
          insert a personalised field
        </span>
      </div>
      <Notice message={error} />
      <MergeTagHelp />
      <div className="template-editor-frame">
        {loading && <Loading />}
        <div ref={container} className="templatical-container" />
      </div>
      <MergeTagPickerModal
        request={mergeTagRequest}
        onClose={closeMergeTagPicker}
      />
    </div>
  );
}
