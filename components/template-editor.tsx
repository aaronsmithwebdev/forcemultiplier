"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Braces } from "lucide-react";
import { templateMediaProvider } from "./template-media";
import { init, type TemplaticalEditor } from "@templatical/editor";
import type { MergeTag, TemplateContent } from "@templatical/types";
import "@templatical/editor/style.css";
import { api, Loading, Notice } from "./common";
import { customizeTemplaticalEditor } from "./templatical-editor";
import { TEMPLATICAL_CUSTOM_BLOCKS } from "@/lib/custom-social-icons";
import {
  MergeTagHelp,
  MergeTagPickerModal,
  useMergeTagPicker,
} from "./merge-tag-picker";

export function TemplateEditor({ id }: { id: string }) {
  const container = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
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

    async function mount() {
      try {
        const tags: MergeTag[] = await api("templates/merge-tags");
        if (cancelled || !container.current) return;
        const templates = {
          load: (templateId: string) => api(`templates/${templateId}`),
          create: (input: { name?: string; content: TemplateContent }) =>
            api("templates", "POST", input),
          save: (
            templateId: string,
            patch: Partial<{ name: string; content: TemplateContent }>,
          ) => api(`templates/${templateId}`, "PATCH", patch),
          autoSave: false,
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
          },
          onError: (cause) => setError(cause.message),
        });
        if (cancelled) {
          instance.unmount();
          return;
        }
        editor = instance;
        stopIssueTooltips = customizeTemplaticalEditor(
          container.current!,
          instance,
        );
        stopMergeTagCapture = bindMergeTagContainer(container.current!);
        await editor.load(id);
        if (!cancelled) setLoading(false);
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
      stopIssueTooltips();
      stopMergeTagCapture();
      closeMergeTagPicker(null);
      editor?.unmount();
    };
  }, [bindMergeTagContainer, closeMergeTagPicker, id, requestMergeTag]);

  return (
    <div className="template-editor-page">
      <div className="template-editor-toolbar">
        <Link href="/templates" className="back-link">
          <ArrowLeft size={15} /> Template library
        </Link>
        <span>
          <Braces size={15} /> Type <code>{"{{"}</code> to insert a personalised
          field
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
