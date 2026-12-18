"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { ArrowLeft, Braces, Sparkles } from "lucide-react";
import { templateMediaProvider } from "./template-media";
import { init, type TemplaticalEditor } from "@templatical/editor";
import type { MergeTag, TemplateContent } from "@templatical/types";
import "@templatical/editor/style.css";
import { api, Button, Loading, Notice } from "./common";
import { EditorUndoStack } from "@/lib/editor-history";
import { AiAssistantDrawer } from "./ai-assistant-drawer";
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
  const historyRef = useRef(new EditorUndoStack<TemplateContent>());
  const saveSerializerRef = useRef<SaveSerializer<
    [string, Partial<{ name: string; content: TemplateContent }>],
    unknown
  > | null>(null);
  const [loading, setLoading] = useState(true);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState("");
  const [aiOpen, setAiOpen] = useState(false);
  const [isEmptyCanvas, setIsEmptyCanvas] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("ai") === "1") {
      setAiOpen(true);
    }
  }, []);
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
          branding: false,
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
          onChange: (content) => setIsEmptyCanvas(content.blocks.length === 0),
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
        setIsEmptyCanvas(instance.getContent().blocks.length === 0);
        stopIssueTooltips = customizeTemplaticalEditor(
          container.current,
          instance,
          { history: historyRef.current },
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

  function handleAiApplyContent(nextContent: TemplateContent) {
    if (!editorRef.current) return;
    editorRef.current.setContent(nextContent);
    historyRef.current.record(nextContent);
    setIsEmptyCanvas(nextContent.blocks.length === 0);
    setError("");
  }

  return (
    <div className="template-editor-page">
      <div className="template-editor-toolbar">
        <Link href="/templates" className="back-link" onClick={handleBackClick}>
          <ArrowLeft size={15} /> Template library
        </Link>
        <div className="template-editor-toolbar-right">
          <span>
            <Braces size={15} /> Changes auto-save · Type <code>{"{{"}</code> to
            insert a personalised field
          </span>
          <Button
            variant={aiOpen ? "secondary" : ""}
            className="ai-toolbar-toggle"
            onClick={() => setAiOpen((prev) => !prev)}
          >
            <Sparkles size={15} />{" "}
            {aiOpen ? "Hide AI Assistant" : "AI Assistant"}
          </Button>
        </div>
      </div>
      <Notice message={error} />
      <MergeTagHelp />
      {!loading && !aiOpen && isEmptyCanvas && (
        <div className="ai-empty-banner">
          <div>
            <Sparkles size={16} />
            <span>
              <strong>Build faster with AI:</strong> describe your template or
              generate a custom banner image right from here.
            </span>
          </div>
          <Button className="ai-toolbar-toggle" onClick={() => setAiOpen(true)}>
            <Sparkles size={15} /> Open AI Assistant
          </Button>
        </div>
      )}
      <div className={`template-editor-workspace ${aiOpen ? "ai-open" : ""}`}>
        <div className="template-editor-frame">
          {loading && <Loading />}
          <div ref={container} className="templatical-container" />
        </div>
        <AiAssistantDrawer
          scope={{ kind: "template", id }}
          open={aiOpen}
          onClose={() => setAiOpen(false)}
          getCurrentContent={() => editorRef.current?.getContent() ?? null}
          onApplyContent={handleAiApplyContent}
        />
      </div>
      <MergeTagPickerModal
        request={mergeTagRequest}
        onClose={closeMergeTagPicker}
      />
    </div>
  );
}
