"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Eye } from "lucide-react";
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
import { customizeTemplaticalEditor } from "./templatical-editor";
import { TEMPLATICAL_CUSTOM_BLOCKS } from "@/lib/custom-social-icons";
import {
  MergeTagHelp,
  MergeTagPickerModal,
  useMergeTagPicker,
} from "./merge-tag-picker";

export function CampaignEditor({ id, email }: { id: string; email: string }) {
  const container = useRef<HTMLDivElement>(null);
  const editorRef = useRef<TemplaticalEditor | null>(null);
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
  const {
    request: mergeTagRequest,
    bindContainer: bindMergeTagContainer,
    requestTag: requestMergeTag,
    close: closeMergeTagPicker,
  } = useMergeTagPicker();

  useEffect(() => {
    if (!container.current) return;
    setLoading(true);
    let cancelled = false;
    let editor: TemplaticalEditor | null = null;
    let stopIssueTooltips = () => {};
    let stopMergeTagCapture = () => {};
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
          templates: {
            load: async (campaignId) => {
              return campaignId === id
                ? campaign
                : api(`campaigns/${campaignId}`);
            },
            create: false,
            save: (
              campaignId: string,
              patch: Partial<{ name: string; content: TemplateContent }>,
            ) => api(`campaigns/${campaignId}`, "PATCH", patch),
            autoSave: false,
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
      editorRef.current = null;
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

  async function chooseFooter(nextId: string | null) {
    if (!editorRef.current || saving || nextId === footerId) return;
    const previousId = footerId;
    setFooterId(nextId);
    setSaving(true);
    setChangingFooter(true);
    setError("");
    try {
      await editorRef.current.save();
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
      await editorRef.current.save();
      window.location.assign(`/campaigns/${id}/settings`);
    } catch (cause) {
      setError((cause as Error).message);
      setSaving(false);
    }
  }

  async function saveAsTemplate() {
    if (!editorRef.current) return;
    setSavingTemplate(true);
    setError("");
    try {
      await editorRef.current.save();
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
        <Link href="/campaigns" className="back-link">
          <ArrowLeft size={15} /> Campaigns
        </Link>
        <span>
          <Eye size={15} /> Preview here; tests need saved send settings
        </span>
      </div>
      <CampaignSteps id={id} current="design" />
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
      <div className="template-editor-frame">
        {loading && <Loading />}
        <div ref={container} className="templatical-container" />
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
