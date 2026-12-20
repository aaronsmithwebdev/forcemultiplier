"use client";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, Eye, FileText, Mail, Search, X } from "lucide-react";
import { api, Button, Loading, Notice } from "../common";
import { useDate } from "../time-zone";

type TemplateRow = {
  id: string;
  name: string;
  updatedAt: string;
};

type CampaignRow = {
  id: string;
  name: string;
  subject: string;
  status: string;
  updatedAt: string;
  send: {
    status: string;
    finishedAt: string | null;
  } | null;
};

export type DesignSelection =
  | { kind: "template"; id: string; name: string }
  | { kind: "campaign"; id: string; name: string };

function campaignBadge(row: CampaignRow) {
  if (!row.send) return { label: "Draft", tone: "" };
  if (row.send.status === "sent") return { label: "Sent", tone: "green" };
  if (row.send.status === "canceled") return { label: "Canceled", tone: "" };
  return { label: "Scheduled", tone: "amber" };
}

export function DesignPickerModal({
  open,
  busy = false,
  onClose,
  onSelect,
}: {
  open: boolean;
  busy?: boolean;
  onClose: () => void;
  onSelect: (selection: DesignSelection) => Promise<void> | void;
}) {
  const formatDate = useDate();
  const [tab, setTab] = useState<"templates" | "campaigns">("templates");
  const [search, setSearch] = useState("");
  const [templates, setTemplates] = useState<TemplateRow[] | null>(null);
  const [campaigns, setCampaigns] = useState<CampaignRow[] | null>(null);
  const [error, setError] = useState("");
  const [previewItem, setPreviewItem] = useState<DesignSelection | null>(null);
  const [applyingId, setApplyingId] = useState("");

  useEffect(() => {
    if (!open) return;
    setError("");
    setPreviewItem(null);
    let cancelled = false;
    Promise.all([api("templates"), api("campaigns")])
      .then(([tplRows, campRows]) => {
        if (cancelled) return;
        setTemplates(tplRows);
        setCampaigns(campRows);
        // If there are no saved templates yet but campaigns exist, start on Campaigns tab.
        if (
          Array.isArray(tplRows) &&
          tplRows.length === 0 &&
          Array.isArray(campRows) &&
          campRows.length > 0
        ) {
          setTab("campaigns");
        }
      })
      .catch((cause) => {
        if (!cancelled) setError((cause as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (previewItem) setPreviewItem(null);
        else onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, previewItem, onClose]);

  const query = search.trim().toLowerCase();

  const filteredTemplates = useMemo(() => {
    if (!templates) return [];
    if (!query) return templates;
    return templates.filter((t) => t.name.toLowerCase().includes(query));
  }, [templates, query]);

  const filteredCampaigns = useMemo(() => {
    if (!campaigns) return [];
    if (!query) return campaigns;
    return campaigns.filter(
      (c) =>
        c.name.toLowerCase().includes(query) ||
        (c.subject || "").toLowerCase().includes(query),
    );
  }, [campaigns, query]);

  if (!open) return null;

  async function choose(selection: DesignSelection) {
    setApplyingId(`${selection.kind}:${selection.id}`);
    setError("");
    try {
      await onSelect(selection);
      onClose();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setApplyingId("");
    }
  }

  const loading = templates === null || campaigns === null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Choose an email design"
      onClick={() => onClose()}
    >
      <div
        className="card design-picker-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="design-picker-header">
          <div>
            <h2>
              {previewItem
                ? previewItem.name
                : "Choose from templates or campaigns"}
            </h2>
            <p>
              {previewItem
                ? `Previewing ${previewItem.kind === "template" ? "saved template" : "campaign design"}`
                : "Copy an existing template or reuse the layout of any past or draft campaign."}
            </p>
          </div>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close modal"
            onClick={() => onClose()}
          >
            <X size={16} />
          </button>
        </div>

        <Notice message={error} />

        {previewItem ? (
          <div className="design-picker-full-preview">
            <div className="design-picker-preview-bar">
              <Button onClick={() => setPreviewItem(null)}>
                <ArrowLeft size={15} /> Back to list
              </Button>
              <Button
                variant="primary"
                busy={
                  busy || applyingId === `${previewItem.kind}:${previewItem.id}`
                }
                disabled={busy || Boolean(applyingId)}
                onClick={() => void choose(previewItem)}
              >
                <Check size={15} /> Use this design
              </Button>
            </div>
            <iframe
              className="design-picker-preview-iframe"
              title={`${previewItem.name} full preview`}
              sandbox=""
              src={
                previewItem.kind === "template"
                  ? `/api/templates/${encodeURIComponent(previewItem.id)}/thumbnail`
                  : `/api/campaigns/${encodeURIComponent(previewItem.id)}/thumbnail`
              }
            />
          </div>
        ) : (
          <>
            <div className="design-picker-toolbar">
              <div className="journey-filter-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "templates"}
                  className={`journey-tab${tab === "templates" ? " active" : ""}`}
                  onClick={() => setTab("templates")}
                >
                  <FileText size={14} /> Templates
                  {templates ? ` (${templates.length})` : ""}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "campaigns"}
                  className={`journey-tab${tab === "campaigns" ? " active" : ""}`}
                  onClick={() => setTab("campaigns")}
                >
                  <Mail size={14} /> Campaigns
                  {campaigns ? ` (${campaigns.length})` : ""}
                </button>
              </div>
              <div className="journey-search-form design-picker-search">
                <Search size={15} />
                <input
                  value={search}
                  autoFocus
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={
                    tab === "templates"
                      ? "Search templates..."
                      : "Search campaigns by name or subject..."
                  }
                />
                {search && (
                  <button
                    type="button"
                    className="design-picker-clear"
                    aria-label="Clear search"
                    onClick={() => setSearch("")}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>

            <div className="design-picker-body">
              {loading ? (
                <Loading />
              ) : tab === "templates" ? (
                !filteredTemplates.length ? (
                  <div className="design-picker-empty">
                    <p>
                      {query
                        ? `No templates match "${search}".`
                        : "No saved templates yet. Switch to the Campaigns tab to reuse a past campaign."}
                    </p>
                  </div>
                ) : (
                  <div className="design-picker-grid">
                    {filteredTemplates.map((row) => {
                      const selection: DesignSelection = {
                        kind: "template",
                        id: row.id,
                        name: row.name,
                      };
                      const key = `template:${row.id}`;
                      return (
                        <article key={row.id} className="design-picker-card">
                          <div
                            className="design-picker-thumb"
                            role="button"
                            tabIndex={0}
                            title={`Preview ${row.name}`}
                            onClick={() => setPreviewItem(selection)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ")
                                setPreviewItem(selection);
                            }}
                          >
                            <iframe
                              src={`/api/templates/${encodeURIComponent(row.id)}/thumbnail`}
                              title={`${row.name} thumbnail`}
                              sandbox=""
                              loading="lazy"
                              tabIndex={-1}
                            />
                          </div>
                          <div className="design-picker-meta">
                            <strong title={row.name}>{row.name}</strong>
                            <small>Updated {formatDate(row.updatedAt)}</small>
                          </div>
                          <div className="design-picker-actions">
                            <Button
                              onClick={() => setPreviewItem(selection)}
                              disabled={Boolean(applyingId)}
                            >
                              <Eye size={14} /> Preview
                            </Button>
                            <Button
                              variant="primary"
                              busy={applyingId === key}
                              disabled={busy || Boolean(applyingId)}
                              onClick={() => void choose(selection)}
                            >
                              Use
                            </Button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )
              ) : !filteredCampaigns.length ? (
                <div className="design-picker-empty">
                  <p>
                    {query
                      ? `No campaigns match "${search}".`
                      : "No campaigns found yet."}
                  </p>
                </div>
              ) : (
                <div className="design-picker-grid">
                  {filteredCampaigns.map((row) => {
                    const badge = campaignBadge(row);
                    const selection: DesignSelection = {
                      kind: "campaign",
                      id: row.id,
                      name: row.name,
                    };
                    const key = `campaign:${row.id}`;
                    return (
                      <article key={row.id} className="design-picker-card">
                        <div
                          className="design-picker-thumb"
                          role="button"
                          tabIndex={0}
                          title={`Preview ${row.name}`}
                          onClick={() => setPreviewItem(selection)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ")
                              setPreviewItem(selection);
                          }}
                        >
                          <iframe
                            src={`/api/campaigns/${encodeURIComponent(row.id)}/thumbnail`}
                            title={`${row.name} thumbnail`}
                            sandbox=""
                            loading="lazy"
                            tabIndex={-1}
                          />
                        </div>
                        <div className="design-picker-meta">
                          <div className="design-picker-card-head">
                            <strong title={row.name}>{row.name}</strong>
                            <span
                              className={`badge${badge.tone ? ` ${badge.tone}` : ""}`}
                            >
                              {badge.label}
                            </span>
                          </div>
                          <small className="design-picker-subject">
                            {row.subject || "No subject"}
                          </small>
                          <small>Updated {formatDate(row.updatedAt)}</small>
                        </div>
                        <div className="design-picker-actions">
                          <Button
                            onClick={() => setPreviewItem(selection)}
                            disabled={Boolean(applyingId)}
                          >
                            <Eye size={14} /> Preview
                          </Button>
                          <Button
                            variant="primary"
                            busy={applyingId === key}
                            disabled={busy || Boolean(applyingId)}
                            onClick={() => void choose(selection)}
                          >
                            Use
                          </Button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
