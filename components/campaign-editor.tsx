"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Eye, Sparkles } from "lucide-react";
import { init, type TemplaticalEditor } from "@templatical/editor";
import type { MergeTag, TemplateContent } from "@templatical/types";
import type { ImportReport } from "@templatical/import-html";
import "@templatical/editor/style.css";
import { api, Button, Loading, Notice } from "./common";
import { CampaignSteps } from "./campaign-steps";
import { templateMediaProvider } from "./template-media";
import { FooterPicker, type FooterOption } from "./footer-picker";
import { FooterPreview } from "./footer-preview";
import { footerLayout } from "@/lib/email-layout";
import { EditorUndoStack } from "@/lib/editor-history";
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
import { AiAssistantDrawer } from "./ai-assistant-drawer";

export function CampaignEditor({ id, email }: { id: string; email: string }) {
  const router = useRouter();
  const container = useRef<HTMLDivElement>(null);
  const editorRef = useRef<TemplaticalEditor | null>(null);
  const historyCampaignIdRef = useRef(id);
  const historyRef = useRef(new EditorUndoStack<TemplateContent>());
  const saveSerializerRef = useRef<SaveSerializer<
    [string, Partial<{ name: string; content: TemplateContent }>],
    unknown
  > | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [archive, setArchive] = useState<{
    name: string;
    report: ImportReport;
  } | null>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [footers, setFooters] = useState<FooterOption[]>([]);
  const [footerId, setFooterId] = useState<string | null>(null);
  const [changingFooter, setChangingFooter] = useState(false);

  const [footerRevision, setFooterRevision] = useState(0);
  const [designContent, setDesignContent] = useState<TemplateContent | null>(
    null,
  );
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [aiOpen, setAiOpen] = useState(false);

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
    if (historyCampaignIdRef.current !== id) {
      historyCampaignIdRef.current = id;
      historyRef.current = new EditorUndoStack<TemplateContent>();
    }
    setLoading(true);
    let cancelled = false;
    let editor: TemplaticalEditor | null = null;
    let stopIssueTooltips = () => {};
    let stopMergeTagCapture = () => {};
    const saveSerializer = createSaveSerializer(
      (
        campaignId: string,
        patch: Partial<{ name: string; content: TemplateContent }>,
      ) => api(`campaigns/${campaignId}`, "PATCH", patch),
    );
    saveSerializerRef.current = saveSerializer;

    async function mount() {
      try {
        const [tags, campaign, footerRows]: [
          MergeTag[],
          {
            id: string;
            name: string;
            content: TemplateContent;
            footerId: string | null;
            footer: { content: TemplateContent } | null;
            sourceArchiveId: string | null;
            sourceArchive: { campaignName: string } | null;
            conversionReport: ImportReport | null;
          },
          FooterOption[],
        ] = await Promise.all([
          api("templates/merge-tags"),
          api(`campaigns/${id}`),
          api("footers"),
        ]);
        if (cancelled || !container.current) return;
        setFooters(footerRows);
        setFooterId(campaign.footerId);
        setDesignContent(campaign.content);
        if (campaign.sourceArchiveId && campaign.conversionReport)
          setArchive({
            name: campaign.sourceArchive?.campaignName || campaign.name,
            report: campaign.conversionReport,
          });
        const instance = await init({
          container: container.current,
          branding: false,
          layout: footerLayout(
            campaign.content,
            campaign.footer?.content ?? null,
          ),
          mergeTags: {
            syntax: "liquid",
            tags,
            onRequest: (context) => requestMergeTag(tags, context),
          },
          media: templateMediaProvider(),
          customBlocks: TEMPLATICAL_CUSTOM_BLOCKS,
          changeDebounce: AUTO_SAVE_DEBOUNCE_MS,
          templates: {
            load: async (campaignId) => {
              return campaignId === id
                ? campaign
                : api(`campaigns/${campaignId}`);
            },
            create: false,
            save: saveSerializer.save,
            autoSave: true,
            onSaved: () => setError(""),
          },
          versionHistory: {
            list: (campaignId) => api(`campaigns/${campaignId}/versions`),
            get: async (campaignId, versionId) =>
              (await api(`campaigns/${campaignId}/versions/${versionId}`))
                .content,
            create: false,
            restore: (campaignId, versionId) =>
              api(
                `campaigns/${campaignId}/versions/${versionId}/restore`,
                "POST",
              ),
            onRestored: (restored) => {
              setError("");
              setDesignContent(restored.content);
            },
          },
          lint: {},
          htmlBlockPreview: true,
          testEmail: {
            allowedRecipients: [email],
            defaultRecipient: email,
            send: ({ recipient, content }) =>
              api(`campaigns/${id}/test`, "POST", { recipient, content }),
          },
          onChange: setDesignContent,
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
          {
            history: historyRef.current,
            onContentRestored: setDesignContent,
          },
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
  }, [
    bindMergeTagContainer,
    closeMergeTagPicker,
    email,
    footerRevision,
    id,
    requestMergeTag,
  ]);

  useEffect(() => {
    if (!designContent || loading || changingFooter) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setPreviewError("");
      void api(`campaigns/${id}/design-preview`, "POST", {
        content: designContent,
      })
        .then(({ html }) => {
          if (!cancelled) setPreviewHtml(html);
        })
        .catch((cause) => {
          if (!cancelled) setPreviewError(cause.message);
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id, designContent, footerId, loading, changingFooter]);

  async function flushPendingSave() {
    if (saveSerializerRef.current) {
      await saveSerializerRef.current.flush(editorRef.current);
    } else if (editorRef.current?.isDirty()) {
      await editorRef.current.save();
    }
  }

  function handleGuardedNavigate(
    href: string,
    event: MouseEvent<HTMLAnchorElement>,
    useHardNavigation = false,
  ) {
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
    if (saving) return;
    setSaving(true);
    setError("");
    void flushPendingSave()
      .then(() => {
        if (useHardNavigation) {
          window.location.assign(href);
        } else {
          router.push(href);
        }
      })
      .catch((cause) => {
        setError((cause as Error).message);
        setSaving(false);
      });
  }

  async function chooseFooter(nextId: string | null) {
    if (!editorRef.current || saving || nextId === footerId) return;
    const previousId = footerId;
    setFooterId(nextId);
    setSaving(true);
    setChangingFooter(true);
    setError("");
    try {
      await flushPendingSave();
      await api(`campaigns/${id}`, "PATCH", { footerId: nextId });
      setPreviewHtml("");
      setFooterRevision((revision) => revision + 1);
    } catch (cause) {
      setFooterId(previousId);
      setError((cause as Error).message);
    } finally {
      setSaving(false);
      setChangingFooter(false);
    }
  }

  async function saveAndGoTo() {
    if (!editorRef.current) return;
    setSaving(true);
    setError("");
    try {
      await flushPendingSave();
      window.location.assign(`/campaigns/${id}/settings`);
    } catch (cause) {
      setError((cause as Error).message);
      setSaving(false);
    }
  }

  async function handleAiApplyContent(nextContent: TemplateContent) {
    if (!editorRef.current) return;
    editorRef.current.setContent(nextContent);
    historyRef.current.record(nextContent);
    setDesignContent(nextContent);
    setError("");
  }

  async function handleAiApplyMetadata(metadata: {
    subject?: string;
    preheader?: string;
  }) {
    await flushPendingSave();
    await api(`campaigns/${id}`, "PATCH", metadata);
  }

  async function saveAsTemplate() {
    if (!editorRef.current) return;
    setSavingTemplate(true);
    setError("");
    try {
      await flushPendingSave();
      const campaign = await api(`campaigns/${id}`);
      const template = await api("templates", "POST", {
        name: campaign.name,
        content: campaign.content,
      });
      window.location.assign(`/templates/${template.id}`);
    } catch (cause) {
      setError((cause as Error).message);
      setSavingTemplate(false);
    }
  }

  const conversionWarnings = archive
    ? [
        ...archive.report.warnings,
        ...archive.report.entries
          .filter((entry) => entry.note)
          .map((entry) => `${entry.sourceTag}: ${entry.note}`),
      ]
    : [];

  return (
    <div className="template-editor-page campaign-editor-page">
      <div className="template-editor-toolbar">
        <Link
          href="/campaigns"
          className="back-link"
          onClick={(event) => handleGuardedNavigate("/campaigns", event)}
        >
          <ArrowLeft size={15} /> Campaigns
        </Link>
        <div className="template-editor-toolbar-right">
          <span>
            <Eye size={15} /> Changes auto-save; tests need saved send settings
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
      <CampaignSteps
        id={id}
        current="design"
        onNavigate={(href, event) => handleGuardedNavigate(href, event, true)}
      />
      <Notice message={error} />
      {archive && (
        <section className="card archive-conversion-report">
          <h2>Converted from {archive.name}</h2>
          <p>
            {archive.report.summary.converted} converted ·{" "}
            {archive.report.summary.approximated} approximated ·{" "}
            {archive.report.summary.htmlFallback} HTML fallback ·{" "}
            {archive.report.summary.skipped} skipped. Preview desktop and
            mobile, then review links, images, merge tags, footer, and text
            before sending.
          </p>
          {conversionWarnings.length > 0 && (
            <details>
              <summary>Conversion warnings</summary>
              <ul>
                {conversionWarnings.map((warning, index) => (
                  <li key={index}>{warning}</li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
      <MergeTagHelp />
      {!loading &&
        !aiOpen &&
        designContent &&
        designContent.blocks.length === 0 && (
          <div className="ai-empty-banner">
            <div>
              <Sparkles size={16} />
              <span>
                <strong>Build faster with AI:</strong> describe your email or
                generate a custom banner image right from here.
              </span>
            </div>
            <Button
              className="ai-toolbar-toggle"
              onClick={() => setAiOpen(true)}
            >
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
          scope={{ kind: "campaign", id }}
          open={aiOpen}
          onClose={() => setAiOpen(false)}
          getCurrentContent={() =>
            editorRef.current?.getContent() ?? designContent
          }
          onApplyContent={(next) => void handleAiApplyContent(next)}
          onApplyMetadata={handleAiApplyMetadata}
        />
      </div>
      <MergeTagPickerModal
        request={mergeTagRequest}
        onClose={closeMergeTagPicker}
      />
      {designContent && (
        <section className="card campaign-footer-picker">
          <div className="section-toolbar">
            <div>
              <h2>Email footer</h2>
              <p>
                Choose a finishing touch. See it connected to your design below.
              </p>
            </div>
            <Link href="/footers" target="_blank" rel="noopener noreferrer">
              Manage footers ↗
            </Link>
          </div>
          <fieldset className="campaign-footer-field">
            <legend>Choose an email footer</legend>
            <FooterPicker
              footers={footers}
              value={footerId}
              disabled={saving || loading}
              onChange={(nextId) => void chooseFooter(nextId)}
            />
            {changingFooter && <p role="status">Saving footer…</p>}
            {archive && (
              <p>
                Remove imported footer blocks from the design to avoid a
                duplicate.
              </p>
            )}
          </fieldset>
          <div className="campaign-connected-preview">
            <div className="campaign-preview-heading">
              <strong>Email preview</strong>
              <span>
                {footerId
                  ? footers.find((footer) => footer.id === footerId)?.name
                  : "No footer"}
              </span>
            </div>
            <Notice message={previewError} />
            {previewHtml ? (
              <FooterPreview
                html={previewHtml}
                title="Email design with selected footer"
                className="campaign-email-preview"
              />
            ) : (
              <p role="status">Rendering your email…</p>
            )}
          </div>
        </section>
      )}
      <div className="campaign-next-actions campaign-design-actions">
        {archive && (
          <Button
            variant="secondary"
            busy={savingTemplate}
            disabled={saving}
            onClick={() => void saveAsTemplate()}
          >
            Save as template
          </Button>
        )}
        <Button busy={saving} onClick={() => void saveAndGoTo()}>
          Save and continue <ArrowRight size={16} />
        </Button>
      </div>
    </div>
  );
}
