"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Eye, FileText, Save, Send, Sparkles } from "lucide-react";
import { init, type TemplaticalEditor } from "@templatical/editor";
import type { MergeTag, TemplateContent } from "@templatical/types";
import "@templatical/editor/style.css";
import { api, Button, Loading, Notice } from "../common";
import { templateMediaProvider } from "../template-media";
import { FooterPicker, type FooterOption } from "../footer-picker";
import { FooterPreview } from "../footer-preview";
import { footerLayout } from "@/lib/email-layout";
import { EditorUndoStack } from "@/lib/editor-history";
import {
  AUTO_SAVE_DEBOUNCE_MS,
  createSaveSerializer,
  customizeTemplaticalEditor,
  type SaveSerializer,
} from "../templatical-editor";
import { TEMPLATICAL_CUSTOM_BLOCKS } from "@/lib/custom-social-icons";
import {
  MergeTagHelp,
  MergeTagPickerModal,
  useMergeTagPicker,
} from "../merge-tag-picker";
import { AiAssistantDrawer } from "../ai-assistant-drawer";

type JourneyEmailDetail = {
  id: string;
  stepId: string;
  name: string;
  content: TemplateContent;
  subject: string;
  preheader: string;
  fromName: string;
  fromEmail: string;
  replyToEmail: string;
  serviceNotice: boolean;
  preferenceCategoryId: string | null;
  footerId: string | null;
  footer: { id: string; name: string; content: TemplateContent } | null;
  journey: { id: string; name: string; status: string };
  version: { id: string; versionNumber: number; status: string };
};

type TemplateOption = { id: string; name: string };

export function JourneyEmailEditor({
  journeyId,
  emailId,
  userEmail,
}: {
  journeyId: string;
  emailId: string;
  userEmail: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const editorRef = useRef<TemplaticalEditor | null>(null);
  const historyRef = useRef(new EditorUndoStack<TemplateContent>());
  const saveSerializerRef = useRef<SaveSerializer<
    [string, Partial<{ name: string; content: TemplateContent }>],
    unknown
  > | null>(null);

  const [detail, setDetail] = useState<JourneyEmailDetail | null>(null);
  const [footers, setFooters] = useState<FooterOption[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [footerId, setFooterId] = useState<string | null>(null);
  const [changingFooter, setChangingFooter] = useState(false);
  const [footerRevision, setFooterRevision] = useState(0);
  const [designContent, setDesignContent] = useState<TemplateContent | null>(
    null,
  );
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [modalPreviewHtml, setModalPreviewHtml] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [testTo, setTestTo] = useState(userEmail);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const [subject, setSubject] = useState("");
  const [preheader, setPreheader] = useState("");
  const [fromName, setFromName] = useState("");
  const [fromEmail, setFromEmail] = useState("");
  const [replyToEmail, setReplyToEmail] = useState("");

  const {
    request: mergeTagRequest,
    bindContainer: bindMergeTagContainer,
    requestTag: requestMergeTag,
    close: closeMergeTagPicker,
  } = useMergeTagPicker();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("ai") === "1") {
      setAiOpen(true);
    }
  }, []);

  useEffect(() => {
    if (!container.current) return;
    setLoading(true);
    let cancelled = false;
    let editor: TemplaticalEditor | null = null;
    let stopIssueTooltips = () => {};
    let stopMergeTagCapture = () => {};

    const saveSerializer = createSaveSerializer(
      (
        _id: string,
        patch: Partial<{ name: string; content: TemplateContent }>,
      ) => api(`journeys/${journeyId}/emails/${emailId}`, "PATCH", patch),
    );
    saveSerializerRef.current = saveSerializer;

    async function mount() {
      try {
        const [tags, emailRow, footerRows, templateRows]: [
          MergeTag[],
          JourneyEmailDetail,
          FooterOption[],
          TemplateOption[],
        ] = await Promise.all([
          api("templates/merge-tags"),
          api(`journeys/${journeyId}/emails/${emailId}`),
          api("footers"),
          api("templates"),
        ]);
        if (cancelled || !container.current) return;
        setDetail(emailRow);
        setFooters(footerRows);
        setTemplates(templateRows);
        setFooterId(emailRow.footerId);
        setDesignContent(emailRow.content);
        setSubject(emailRow.subject);
        setPreheader(emailRow.preheader);
        setFromName(emailRow.fromName);
        setFromEmail(emailRow.fromEmail);
        setReplyToEmail(emailRow.replyToEmail);

        const editable = emailRow.version.status === "draft";

        const instance = await init({
          container: container.current,
          branding: false,
          layout: footerLayout(
            emailRow.content,
            emailRow.footer?.content ?? null,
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
            load: async () => emailRow,
            create: false,
            save: editable ? saveSerializer.save : async () => emailRow,
            autoSave: editable,
            onSaved: () => setError(""),
          },
          lint: {},
          htmlBlockPreview: true,
          onChange: setDesignContent,
          onError: (cause) => setError(cause.message),
        });
        if (cancelled) {
          instance.unmount();
          return;
        }
        editor = instance;
        editorRef.current = instance;
        await editor.load(emailId);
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
    emailId,
    footerRevision,
    journeyId,
    requestMergeTag,
  ]);

  const isDraft = detail?.version.status === "draft";

  useEffect(() => {
    if (!designContent || loading || changingFooter) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setPreviewError("");
      void api(`journeys/${journeyId}/emails/${emailId}/preview`, "POST", {
        content: designContent,
      })
        .then(({ html }) => {
          if (!cancelled) setPreviewHtml(html);
        })
        .catch((cause) => {
          if (!cancelled) setPreviewError((cause as Error).message);
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [journeyId, emailId, designContent, footerId, loading, changingFooter]);

  async function saveAll() {
    if (!isDraft) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const content = editorRef.current?.getContent() ?? designContent;
      await api(`journeys/${journeyId}/emails/${emailId}`, "PATCH", {
        subject,
        preheader,
        fromName,
        fromEmail,
        replyToEmail,
        ...(content ? { content } : {}),
      });
      setMessage("Journey email saved.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function handleFooterChange(nextFooterId: string | null) {
    if (!isDraft || nextFooterId === footerId) return;
    setChangingFooter(true);
    setError("");
    try {
      const content = editorRef.current?.getContent() ?? designContent;
      await api(`journeys/${journeyId}/emails/${emailId}`, "PATCH", {
        footerId: nextFooterId,
        ...(content ? { content } : {}),
      });
      setFooterId(nextFooterId);
      setFooterRevision((r) => r + 1);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setChangingFooter(false);
    }
  }

  async function handleApplyTemplate(templateId: string) {
    if (!templateId || !isDraft) return;
    if (
      !window.confirm(
        "Replace this email's body with the selected reusable template?",
      )
    )
      return;
    setError("");
    try {
      await api(
        `journeys/${journeyId}/emails/${emailId}/apply-template`,
        "POST",
        { templateId },
      );
      setFooterRevision((r) => r + 1);
      setMessage("Template applied.");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  async function handlePreview() {
    setError("");
    try {
      const content = editorRef.current?.getContent() ?? designContent;
      if (!content) return;
      const res = await api(
        `journeys/${journeyId}/emails/${emailId}/preview`,
        "POST",
        { content },
      );
      setModalPreviewHtml(res.html);
    } catch (cause) {
      setError((cause as Error).message);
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
    if (saveSerializerRef.current) {
      await saveSerializerRef.current.flush(editorRef.current);
    }
    await api(`journeys/${journeyId}/emails/${emailId}`, "PATCH", metadata);
    if (metadata.subject !== undefined) setSubject(metadata.subject);
    if (metadata.preheader !== undefined) setPreheader(metadata.preheader);
  }

  async function handleTestSend() {
    if (!testTo.trim()) return;
    setError("");
    setMessage("");
    try {
      if (isDraft) await saveAll();
      await api(`journeys/${journeyId}/emails/${emailId}/test-send`, "POST", {
        recipient: testTo.trim(),
      });
      setMessage(`Test email sent to ${testTo.trim()}.`);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  return (
    <div className="campaign-editor-page journey-email-editor-page">
      <div className="journey-topbar">
        <div className="journey-topbar-left">
          <Link href={`/journeys/${journeyId}`} className="journey-back-link">
            <ArrowLeft size={15} /> Back to {detail?.journey.name || "Journey"}
          </Link>
          <div className="journey-title-block">
            <h1>{detail?.name || "Journey email"}</h1>
            {detail && (
              <span className="journey-meta-pill">
                v{detail.version.versionNumber} ({detail.version.status})
              </span>
            )}
          </div>
        </div>
        <div className="journey-topbar-actions">
          {isDraft && templates.length > 0 && (
            <label className="journey-template-select">
              <FileText size={14} />
              <select
                aria-label="Load template"
                defaultValue=""
                onChange={(e) => {
                  const val = e.target.value;
                  e.target.value = "";
                  void handleApplyTemplate(val);
                }}
              >
                <option value="">Load template...</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Button onClick={() => void handlePreview()}>
            <Eye size={15} /> Preview
          </Button>
          {isDraft && (
            <Button
              variant={aiOpen ? "secondary" : ""}
              className="ai-toolbar-toggle"
              onClick={() => setAiOpen((prev) => !prev)}
            >
              <Sparkles size={15} />{" "}
              {aiOpen ? "Hide AI Assistant" : "AI Assistant"}
            </Button>
          )}
          {isDraft && (
            <Button
              variant="primary"
              onClick={() => void saveAll()}
              disabled={saving}
            >
              <Save size={15} /> {saving ? "Saving..." : "Save"}
            </Button>
          )}
        </div>
      </div>

      <Notice message={error} />
      <Notice message={message} success />
      {!loading && detail && !isDraft && (
        <Notice message="This email belongs to a published version and is read-only. Create a new draft version on the Journey page to edit it." />
      )}

      <div className="card journey-email-settings-bar">
        <label>
          Subject line
          <input
            disabled={!isDraft}
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Subject line (supports {{contact.FirstName|there}})"
          />
        </label>
        <label>
          From name
          <input
            disabled={!isDraft}
            value={fromName}
            onChange={(e) => setFromName(e.target.value)}
          />
        </label>
        <label>
          From email
          <input
            disabled={!isDraft}
            value={fromEmail}
            onChange={(e) => setFromEmail(e.target.value)}
          />
        </label>
        <label>
          Reply-To
          <input
            disabled={!isDraft}
            value={replyToEmail}
            onChange={(e) => setReplyToEmail(e.target.value)}
          />
        </label>
        <div className="journey-email-test-group">
          <label>
            Test recipient
            <div className="journey-inline-action">
              <input
                type="email"
                value={testTo}
                onChange={(e) => setTestTo(e.target.value)}
              />
              <Button onClick={() => void handleTestSend()}>
                <Send size={14} /> Send test
              </Button>
            </div>
          </label>
        </div>
      </div>

      <MergeTagHelp />

      {!loading &&
        isDraft &&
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
          <div className="templatical-container" ref={container} />
        </div>
        {isDraft && (
          <AiAssistantDrawer
            scope={{ kind: "journey_email", id: emailId }}
            open={aiOpen}
            onClose={() => setAiOpen(false)}
            getCurrentContent={() =>
              editorRef.current?.getContent() ?? designContent
            }
            onApplyContent={(next) => void handleAiApplyContent(next)}
            onApplyMetadata={handleAiApplyMetadata}
          />
        )}
      </div>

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
              disabled={!isDraft || saving || loading || changingFooter}
              onChange={(nextId) => void handleFooterChange(nextId)}
            />
            {changingFooter && <p role="status">Saving footer…</p>}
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

      {modalPreviewHtml && (
        <div
          className="modal-backdrop"
          onClick={() => setModalPreviewHtml("")}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="card journey-preview-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="journey-inspector-head">
              <h2>Rendered email preview</h2>
              <Button onClick={() => setModalPreviewHtml("")}>Close</Button>
            </div>
            <iframe
              title="Email preview"
              sandbox=""
              srcDoc={modalPreviewHtml}
              className="journey-preview-frame"
            />
          </div>
        </div>
      )}

      <MergeTagPickerModal
        request={mergeTagRequest}
        onClose={closeMergeTagPicker}
      />
    </div>
  );
}
