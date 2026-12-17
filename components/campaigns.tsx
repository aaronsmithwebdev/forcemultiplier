"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  MailPlus,
  MoreHorizontal,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api, Button, Empty, Heading, Loading, Notice } from "./common";
import { useDate } from "./time-zone";

type CampaignMetrics = {
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
  unsubscribed: number;
  opened: number;
  inferredOpened: number;
  proxyOnlyOpened: number;
  clicked: number;
  botOnlyClicked: number;
  openRate: number;
  clickRate: number;
  rateBasis: "delivered" | "sent";
};
type CampaignRow = {
  id: string;
  name: string;
  status: string;
  subject: string;
  updatedAt: string;
  send: {
    id?: string;
    status: string;
    createdAt: string;
    scheduledAt: string | null;
    finishedAt: string | null;
    _count: { recipients: number };
    metrics?: CampaignMetrics | null;
  } | null;
};
type TemplateRow = { id: string; name: string };

export function campaignListStatus(row: CampaignRow) {
  if (!row.send) return { label: "Draft", group: "draft", tone: "" };
  if (row.send.status === "sent")
    return { label: "Sent", group: "sent", tone: "green" };
  if (row.send.status === "canceled")
    return { label: "Canceled", group: "canceled", tone: "" };
  if (row.send.status === "refreshing" && row.send.scheduledAt)
    return { label: "Scheduled", group: "active", tone: "amber" };
  if (["waiting", "scheduled", "queued"].includes(row.send.status))
    return {
      label: row.send.status === "queued" ? "Queued" : "Scheduled",
      group: "active",
      tone: "amber",
    };
  if (["failed", "review"].includes(row.send.status))
    return { label: "Needs review", group: "active", tone: "amber" };
  return { label: "In progress", group: "active", tone: "amber" };
}

export function Campaigns() {
  const date = useDate();
  const [rows, setRows] = useState<CampaignRow[] | null>(null);
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  useEffect(() => {
    if (!openMenuId) return;
    const onPointerDown = (event: PointerEvent) => {
      const menu =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-campaign-menu]")
          : null;
      if (menu?.dataset.campaignMenu !== openMenuId) setOpenMenuId(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenMenuId(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenuId]);

  useEffect(() => {
    Promise.all([api("campaigns"), api("templates")])
      .then(([campaignRows, templateRows]) => {
        setRows(campaignRows);
        setTemplates(templateRows);
      })
      .catch((cause) => setError(cause.message));
  }, []);

  const filtered = rows?.filter(
    (row) =>
      (filter === "all" || campaignListStatus(row).group === filter) &&
      `${row.name} ${row.subject}`.toLowerCase().includes(search.toLowerCase()),
  );

  async function create(startWithAi = false) {
    setBusy(startWithAi ? "create-ai" : "create");
    setError("");
    try {
      const campaign = await api("campaigns", "POST", {
        name,
        ...(templateId ? { templateId } : {}),
      });
      window.location.assign(
        `/campaigns/${campaign.id}/design${startWithAi ? "?ai=1" : ""}`,
      );
    } catch (cause) {
      setError((cause as Error).message);
      setBusy("");
    }
  }

  async function remove(row: CampaignRow) {
    if (!window.confirm(`Delete the draft campaign “${row.name}”?`)) return;
    setBusy(row.id);
    setError("");
    try {
      await api(`campaigns/${row.id}`, "DELETE");
      setRows((current) => current?.filter((item) => item.id !== row.id) || []);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }

  return (
    <>
      <Heading
        title="Campaigns"
        action={
          <Button onClick={() => setCreating(true)}>
            <Plus size={17} /> New campaign
          </Button>
        }
      />
      <Notice message={error} />
      {creating && (
        <section className="card campaign-create-card">
          <div>
            <span className="step-number">1</span>
            <div>
              <h2>Name your campaign</h2>
              <p>This internal name helps you find the draft later.</p>
            </div>
          </div>
          <label>
            Campaign name
            <input
              autoFocus
              maxLength={120}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. September supporter update"
            />
          </label>
          <label>
            Starting design <small>Optional</small>
            <select
              value={templateId}
              onChange={(event) => setTemplateId(event.target.value)}
            >
              <option value="">Blank email</option>
              {templates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name}
                </option>
              ))}
            </select>
          </label>
          <div className="form-actions">
            <Button variant="ghost" onClick={() => setCreating(false)}>
              Cancel
            </Button>
            <Button
              variant="secondary"
              busy={busy === "create-ai"}
              disabled={!name.trim() || Boolean(busy)}
              onClick={() => void create(true)}
            >
              <Sparkles size={15} /> Start with AI
            </Button>
            <Button
              busy={busy === "create"}
              disabled={!name.trim() || Boolean(busy)}
              onClick={() => void create(false)}
            >
              Continue to design
            </Button>
          </div>
        </section>
      )}
      <section className="card campaign-list">
        <div className="campaign-list-toolbar">
          <div
            className="campaign-filters"
            role="group"
            aria-label="Filter campaigns"
          >
            {(["all", "draft", "sent", "active", "canceled"] as const).map(
              (value) => (
                <button
                  key={value}
                  type="button"
                  className={filter === value ? "selected" : ""}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {
                    {
                      all: "All",
                      draft: "Drafts",
                      sent: "Sent",
                      active: "Sending & review",
                      canceled: "Canceled",
                    }[value]
                  }
                  {rows && (
                    <span>
                      {value === "all"
                        ? rows.length
                        : rows.filter(
                            (row) => campaignListStatus(row).group === value,
                          ).length}
                    </span>
                  )}
                </button>
              ),
            )}
          </div>
          <div className="search-box">
            <Search size={17} />
            <input
              aria-label="Search campaigns"
              placeholder="Search campaigns…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
        </div>
        {!rows ? (
          <Loading />
        ) : !filtered?.length ? (
          <Empty
            title={
              search || filter !== "all"
                ? "No matching campaigns"
                : "No campaigns"
            }
          >
            {!search && filter === "all" && (
              <Button onClick={() => setCreating(true)}>
                <MailPlus size={17} /> Create a campaign
              </Button>
            )}
          </Empty>
        ) : (
          <div className="campaign-list-rows">
            {filtered.map((row) => {
              const status = campaignListStatus(row);
              const href = `/campaigns/${row.id}/${
                row.send?.status === "sent"
                  ? "results"
                  : row.send
                    ? "audience"
                    : "design"
              }`;
              const metrics = row.send?.metrics;
              return (
                <article className="campaign-list-row" key={row.id}>
                  <div className="campaign-list-thumbnail">
                    <iframe
                      src={`/api/campaigns/${row.id}/thumbnail`}
                      title={`${row.name} email thumbnail`}
                      sandbox=""
                      loading="lazy"
                      tabIndex={-1}
                    />
                  </div>
                  <div className="campaign-list-main">
                    <Link className="campaign-list-title" href={href}>
                      {row.name}
                    </Link>
                    <p>{row.subject || "Subject not set"}</p>
                    <div className="campaign-list-meta">
                      <span className={`badge ${status.tone}`}>
                        {status.label}
                      </span>
                      <span>
                        {row.send?.status === "sent" && row.send.finishedAt
                          ? "Sent"
                          : row.send?.scheduledAt &&
                              [
                                "refreshing",
                                "waiting",
                                "scheduled",
                                "queued",
                              ].includes(row.send.status)
                            ? row.send.status === "waiting"
                              ? "Earliest send"
                              : "Send time"
                            : row.send
                              ? "Started"
                              : "Updated"}{" "}
                        {date(
                          row.send?.status === "sent" && row.send.finishedAt
                            ? row.send.finishedAt
                            : row.send?.scheduledAt &&
                                [
                                  "refreshing",
                                  "waiting",
                                  "scheduled",
                                  "queued",
                                ].includes(row.send.status)
                              ? row.send.scheduledAt
                              : row.send?.createdAt || row.updatedAt,
                        )}
                      </span>
                    </div>
                  </div>
                  {row.send?.status === "sent" && (
                    <div
                      className="campaign-list-metrics"
                      aria-label={`Campaign results for ${row.name}`}
                    >
                      <div className="campaign-list-metric">
                        <strong>
                          {(
                            metrics?.sent ?? row.send._count.recipients
                          ).toLocaleString()}
                        </strong>
                        <span>Sent</span>
                      </div>
                      <div
                        className="campaign-list-metric"
                        title={
                          metrics?.proxyOnlyOpened
                            ? `${metrics.opened.toLocaleString()} verified human opens (${metrics.proxyOnlyOpened.toLocaleString()} Apple MPP / proxy auto-opens excluded)`
                            : `${(metrics?.opened ?? 0).toLocaleString()} verified human opens`
                        }
                      >
                        <strong>
                          {metrics ? `${metrics.openRate.toFixed(1)}%` : "0.0%"}
                        </strong>
                        <span>
                          Opened · {(metrics?.opened ?? 0).toLocaleString()}
                        </span>
                      </div>
                      <div
                        className="campaign-list-metric"
                        title={
                          metrics?.botOnlyClicked
                            ? `${metrics.clicked.toLocaleString()} verified human clicks (${metrics.botOnlyClicked.toLocaleString()} bot-only clickers filtered)`
                            : `${(metrics?.clicked ?? 0).toLocaleString()} verified human clicks`
                        }
                      >
                        <strong>
                          {metrics
                            ? `${metrics.clickRate.toFixed(1)}%`
                            : "0.0%"}
                        </strong>
                        <span>
                          Clicked · {(metrics?.clicked ?? 0).toLocaleString()}
                        </span>
                      </div>
                    </div>
                  )}
                  <div className="campaign-list-actions">
                    <Link className="button secondary" href={href}>
                      {row.send?.status === "sent"
                        ? "View results"
                        : row.send
                          ? "View send"
                          : "Continue"}{" "}
                      <ArrowUpRight size={15} />
                    </Link>
                    <div
                      className="campaign-list-menu"
                      data-campaign-menu={row.id}
                    >
                      <button
                        type="button"
                        className="campaign-list-menu-trigger"
                        aria-label={`More actions for ${row.name}`}
                        aria-haspopup="menu"
                        aria-expanded={openMenuId === row.id}
                        onClick={() =>
                          setOpenMenuId((current) =>
                            current === row.id ? null : row.id,
                          )
                        }
                      >
                        <MoreHorizontal size={19} />
                      </button>
                      {openMenuId === row.id && (
                        <div role="menu">
                          {row.send && (
                            <Link
                              role="menuitem"
                              href={`/campaigns/${row.id}/results`}
                              onClick={() => setOpenMenuId(null)}
                            >
                              Results
                            </Link>
                          )}
                          <Link
                            role="menuitem"
                            href={`/campaigns/${row.id}/design`}
                            onClick={() => setOpenMenuId(null)}
                          >
                            Design
                          </Link>
                          <Link
                            role="menuitem"
                            href={`/campaigns/${row.id}/settings`}
                            onClick={() => setOpenMenuId(null)}
                          >
                            Send settings
                          </Link>
                          <Link
                            role="menuitem"
                            href={`/campaigns/${row.id}/audience`}
                            onClick={() => setOpenMenuId(null)}
                          >
                            Audience
                          </Link>
                          {!row.send && (
                            <button
                              role="menuitem"
                              type="button"
                              disabled={busy === row.id}
                              onClick={() => {
                                setOpenMenuId(null);
                                void remove(row);
                              }}
                            >
                              <Trash2 size={15} /> Delete draft
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
