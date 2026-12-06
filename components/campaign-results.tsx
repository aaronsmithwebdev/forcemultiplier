"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Download,
  ExternalLink,
  Filter,
  MousePointerClick,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { api, Button, Empty, Loading, Notice } from "./common";
import { CampaignSteps } from "./campaign-steps";
import { useDate } from "./time-zone";

type Summary = {
  sent: number;
  delivered: number;
  deliveryRate: number | null;
  bounced: number;
  bounceRate: number;
  complained: number;
  complaintRate: number;
  unsubscribed: number;
  unsubscribeRate: number;
  rateBasis: "delivered" | "sent";
  opened: number;
  openRate: number;
  pixelOpened: number;
  inferredOpened: number;
  totalHumanOpens: number;
  proxyOnlyOpened: number;
  proxyAnyOpened: number;
  totalProxyOpens: number;
  rawOpened: number;
  rawOpenRate: number;
  clicked: number;
  clickRate: number;
  clickToOpenRate: number;
  totalHumanClicks: number;
  botOnlyClicked: number;
  botAnyClicked: number;
  totalBotClicks: number;
  rawClicked: number;
  rawClickRate: number;
};

type LinkRow = {
  id: string;
  position: number;
  url: string;
  label: string;
  dynamicField: string | null;
  uniqueHumanClicks: number;
  totalHumanClicks: number;
  uniqueBotClicks: number;
  totalBotClicks: number;
  clickRate: number;
  shareOfClickers: number;
};

type FilterBreakdown = {
  kind: string;
  classification: string;
  reason: string | null;
  events: number;
  recipients: number;
};

type TimelinePoint = {
  bucket: string;
  humanOpens: number;
  proxyOpens: number;
  humanClicks: number;
  botClicks: number;
};

type ResultsPayload = {
  campaign: {
    id: string;
    name: string;
    subject: string;
    fromName: string;
    fromEmail: string;
    serviceNotice: boolean;
    status: string;
  };
  send: {
    id: string;
    status: string;
    broadcastId: string | null;
    scheduledAt: string | null;
    createdAt: string;
    finishedAt: string | null;
    error: string | null;
  } | null;
  summary: Summary | null;
  filtering: FilterBreakdown[];
  links: LinkRow[];
  timeline: {
    granularity: "hour" | "day";
    points: TimelinePoint[];
  };
  trackingHealth: {
    hasDeliveryWebhooks: boolean;
    appleIpFeedFetchedAt: string | null;
    appleIpFeedCount: number;
  };
};

type RecipientRow = {
  email: string;
  name: string | null;
  personId: string | null;
  status: string;
  deliveredAt: string | null;
  bouncedAt: string | null;
  bounceType: string | null;
  bounceDetail: string | null;
  complainedAt: string | null;
  unsubscribedAt: string | null;
  openedAt: string | null;
  openSource: string | null;
  openCount: number;
  proxyOpenedAt: string | null;
  proxyOpenCount: number;
  clickedAt: string | null;
  clickCount: number;
  botClickedAt: string | null;
  botClickCount: number;
  lastEventAt: string | null;
  clickedLinks: {
    linkId: string;
    label: string;
    url: string;
    clicks: number;
    firstClickedAt: string;
  }[];
};

type RecipientsPayload = {
  total: number;
  page: number;
  pageSize: number;
  pages: number;
  recipients: RecipientRow[];
};

const REASON_LABELS: Record<string, string> = {
  apple_mpp_ua: "Apple Mail Privacy Protection (bare Mozilla/5.0 proxy UA)",
  apple_ip: "Apple Mail Privacy Protection (Apple 17.0.0.0/8 network)",
  apple_private_relay:
    "Apple Mail Privacy Protection (iCloud Private Relay egress IP)",
  scanner_ua: "Security scanner or automated bot User-Agent",
  head_request: "Automated HTTP HEAD link/pixel probe",
  prefetch_header: "Client prefetch / preview header",
  missing_ua: "Missing User-Agent header",
  generic_or_missing_ua: "Generic or missing click User-Agent",
  instant_open: "Instant post-delivery automated fetch (< 3s)",
  instant_click: "Instant post-delivery link scan (< 3s)",
  multi_link_burst:
    "Multi-link security scanner burst (multiple links clicked in seconds)",
  ip_sweep_burst:
    "Enterprise gateway sweep (same IP clicked multiple recipients simultaneously)",
  resend_open_no_ua: "Provider open webhook without User-Agent/IP metadata",
};

function fmtPercent(value: number) {
  return `${value.toFixed(1)}%`;
}

function shortUrl(url: string) {
  if (url.startsWith("{{")) return url;
  try {
    const parsed = new URL(url);
    const display = `${parsed.hostname}${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
    return display.length > 76 ? `${display.slice(0, 73)}…` : display;
  } catch {
    return url.length > 76 ? `${url.slice(0, 73)}…` : url;
  }
}

export function CampaignResults({ id }: { id: string }) {
  const date = useDate();
  const [data, setData] = useState<ResultsPayload | null>(null);
  const [recipients, setRecipients] = useState<RecipientsPayload | null>(null);
  const [includeAutomated, setIncludeAutomated] = useState(false);
  const [filter, setFilter] = useState<string>("all");
  const [linkId, setLinkId] = useState<string>("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const [syncingApple, setSyncingApple] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const loadSummary = useCallback(async () => {
    setError("");
    try {
      const result: ResultsPayload = await api(`campaigns/${id}/results`);
      setData(result);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const loadRecipients = useCallback(async () => {
    if (!data?.send) return;
    setLoadingRecipients(true);
    try {
      const query = new URLSearchParams({
        filter,
        page: String(page),
        pageSize: "50",
        ...(linkId ? { linkId } : {}),
        ...(includeAutomated ? { includeBots: "1" } : {}),
        ...(debouncedSearch ? { q: debouncedSearch } : {}),
      });
      const result: RecipientsPayload = await api(
        `campaigns/${id}/results/recipients?${query.toString()}`,
      );
      setRecipients(result);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoadingRecipients(false);
    }
  }, [data?.send, debouncedSearch, filter, id, includeAutomated, linkId, page]);

  useEffect(() => {
    void loadRecipients();
  }, [loadRecipients]);

  async function refreshAll() {
    setMessage("");
    await loadSummary();
    await loadRecipients();
  }

  async function syncAppleRanges() {
    setSyncingApple(true);
    setError("");
    setMessage("");
    try {
      const result = await api(
        `campaigns/${id}/results/refresh-apple-ips`,
        "POST",
      );
      setMessage(
        `Synced ${Number(result.count || 0).toLocaleString()} official Apple iCloud Private Relay / MPP IP ranges.`,
      );
      await loadSummary();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSyncingApple(false);
    }
  }

  function selectLinkFilter(targetLinkId: string) {
    setLinkId(targetLinkId);
    setFilter("all");
    setPage(1);
    const el = document.getElementById("campaign-results-recipients");
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const exportUrl = (() => {
    const query = new URLSearchParams({
      filter,
      ...(linkId ? { linkId } : {}),
      ...(includeAutomated ? { includeBots: "1" } : {}),
      ...(debouncedSearch ? { q: debouncedSearch } : {}),
    });
    return `/api/campaigns/${id}/results/export?${query.toString()}`;
  })();

  if (loading) {
    return (
      <div className="campaign-results-page">
        <Link href="/campaigns" className="back-link">
          <ArrowLeft size={15} /> Campaigns
        </Link>
        <CampaignSteps id={id} current="results" />
        <section className="card">
          <Loading />
        </section>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="campaign-results-page">
        <Link href="/campaigns" className="back-link">
          <ArrowLeft size={15} /> Campaigns
        </Link>
        <Notice message={error || "Campaign results could not be loaded."} />
      </div>
    );
  }

  const summary = data.summary;
  const activeLink = data.links.find((item) => item.id === linkId) ?? null;

  const displayedOpened = summary
    ? includeAutomated
      ? summary.rawOpened
      : summary.opened
    : 0;
  const displayedOpenRate = summary
    ? includeAutomated
      ? summary.rawOpenRate
      : summary.openRate
    : 0;
  const displayedClicked = summary
    ? includeAutomated
      ? summary.rawClicked
      : summary.clicked
    : 0;
  const displayedClickRate = summary
    ? includeAutomated
      ? summary.rawClickRate
      : summary.clickRate
    : 0;
  const displayedCtor =
    displayedOpened > 0
      ? Math.round((displayedClicked / displayedOpened) * 1000) / 10
      : 0;

  const totalFilteredEvents = data.filtering.reduce(
    (sum, item) => sum + item.events,
    0,
  );
  const maxTimelineValue = Math.max(
    1,
    ...data.timeline.points.map(
      (point) =>
        point.humanOpens +
        point.humanClicks +
        (includeAutomated ? point.proxyOpens + point.botClicks : 0),
    ),
  );

  return (
    <div className="campaign-results-page">
      <Link href="/campaigns" className="back-link">
        <ArrowLeft size={15} /> Campaigns
      </Link>
      <CampaignSteps id={id} current="results" />

      <div className="campaign-results-header">
        <div>
          <h1>{data.campaign.name}</h1>
          <p className="campaign-results-subtitle">
            {data.campaign.subject || "Subject not set"}
            {data.campaign.fromEmail
              ? ` · ${data.campaign.fromName ? `${data.campaign.fromName} <${data.campaign.fromEmail}>` : data.campaign.fromEmail}`
              : ""}
            {data.send?.finishedAt
              ? ` · Sent ${date(data.send.finishedAt)}`
              : ""}
          </p>
        </div>
        {data.send && (
          <div className="campaign-results-header-actions">
            <Button variant="secondary" onClick={() => void refreshAll()}>
              <RefreshCw size={15} /> Refresh
            </Button>
            <a className="button secondary" href={exportUrl}>
              <Download size={15} /> Export CSV
            </a>
          </div>
        )}
      </div>

      <Notice message={error} />
      <Notice message={message} success />

      {!data.send || !summary ? (
        <section className="card">
          <Empty title="This campaign has not been sent yet">
            <p>
              Finish choosing your audience and send the campaign to track
              deliveries, verified human opens, and link clicks.
            </p>
            <Link href={`/campaigns/${id}/audience`} className="button">
              Go to audience &amp; send <ArrowUpRight size={15} />
            </Link>
          </Empty>
        </section>
      ) : (
        <>
          <div className="results-mode-bar">
            <div className="results-mode-copy">
              <ShieldCheck size={18} />
              <div>
                <strong>
                  {includeAutomated
                    ? "Showing raw totals including Apple MPP & automated scanner activity"
                    : "Apple MPP auto-opens and security bot clicks excluded"}
                </strong>
                <span>
                  {summary.rateBasis === "delivered"
                    ? `Rates calculated against ${summary.delivered.toLocaleString()} delivered recipients.`
                    : `Rates calculated against ${summary.sent.toLocaleString()} sent recipients.`}
                  {summary.inferredOpened > 0
                    ? ` Includes ${summary.inferredOpened.toLocaleString()} Apple/image-blocked open${summary.inferredOpened === 1 ? "" : "s"} confirmed by a human link click.`
                    : ""}
                </span>
              </div>
            </div>
            <div
              className="campaign-filters"
              role="group"
              aria-label="Tracking filter mode"
            >
              <button
                type="button"
                className={!includeAutomated ? "selected" : ""}
                aria-pressed={!includeAutomated}
                onClick={() => setIncludeAutomated(false)}
              >
                Verified human
              </button>
              <button
                type="button"
                className={includeAutomated ? "selected" : ""}
                aria-pressed={includeAutomated}
                onClick={() => setIncludeAutomated(true)}
              >
                Include MPP &amp; bots
              </button>
            </div>
          </div>

          <section className="results-kpi-grid" aria-label="Campaign metrics">
            <article className="card results-kpi">
              <span className="results-kpi-label">Sent</span>
              <strong>{summary.sent.toLocaleString()}</strong>
              <p>
                {summary.delivered > 0
                  ? `${summary.delivered.toLocaleString()} delivered (${fmtPercent(summary.deliveryRate ?? 0)})`
                  : data.send.status === "sent"
                    ? "Submitted to Resend"
                    : `Status: ${data.send.status}`}
              </p>
            </article>

            <article className="card results-kpi results-kpi-open">
              <span className="results-kpi-label">
                {includeAutomated ? "Opened (All)" : "Opened (Verified)"}
              </span>
              <strong>{fmtPercent(displayedOpenRate)}</strong>
              <p>
                <b>{displayedOpened.toLocaleString()}</b> unique
                {!includeAutomated && summary.totalHumanOpens > 0
                  ? ` · ${summary.totalHumanOpens.toLocaleString()} total opens`
                  : ""}
              </p>
              {!includeAutomated && summary.proxyOnlyOpened > 0 && (
                <small className="results-kpi-note">
                  {summary.proxyOnlyOpened.toLocaleString()} Apple MPP / proxy
                  auto-open{summary.proxyOnlyOpened === 1 ? "" : "s"} excluded
                </small>
              )}
              {!includeAutomated && summary.inferredOpened > 0 && (
                <small className="results-kpi-note">
                  {summary.inferredOpened.toLocaleString()} confirmed via link
                  click
                </small>
              )}
            </article>

            <article className="card results-kpi results-kpi-click">
              <span className="results-kpi-label">
                {includeAutomated ? "Clicked (All)" : "Clicked (Verified)"}
              </span>
              <strong>{fmtPercent(displayedClickRate)}</strong>
              <p>
                <b>{displayedClicked.toLocaleString()}</b> unique ·{" "}
                {fmtPercent(displayedCtor)} click-to-open
              </p>
              {!includeAutomated && summary.totalBotClicks > 0 && (
                <small className="results-kpi-note">
                  {summary.totalBotClicks.toLocaleString()} security scanner /
                  bot click{summary.totalBotClicks === 1 ? "" : "s"} filtered
                </small>
              )}
            </article>

            <article className="card results-kpi">
              <span className="results-kpi-label">Delivery &amp; Opt-outs</span>
              <div className="results-kpi-mini-grid">
                <div>
                  <b>{summary.bounced.toLocaleString()}</b>
                  <span>Bounced</span>
                </div>
                <div>
                  <b>{summary.unsubscribed.toLocaleString()}</b>
                  <span>Unsubscribed</span>
                </div>
                <div>
                  <b>{summary.complained.toLocaleString()}</b>
                  <span>Complaints</span>
                </div>
              </div>
              {!data.trackingHealth.hasDeliveryWebhooks && (
                <small className="results-kpi-note">
                  Enable Resend email.delivered / email.bounced webhooks for
                  delivery status
                </small>
              )}
            </article>
          </section>

          <section className="card results-section">
            <div className="results-section-header">
              <div>
                <h2>
                  <MousePointerClick size={18} /> Clicked links
                </h2>
                <p>
                  {data.links.length
                    ? `${data.links.length} tracked link${data.links.length === 1 ? "" : "s"} in this campaign. Select a link to see everyone who clicked it.`
                    : "No trackable links were recorded for this send."}
                </p>
              </div>
            </div>

            {!data.links.length ? (
              <div className="results-empty-inline">
                Links are captured automatically when new campaigns are sent.
              </div>
            ) : (
              <div className="table-wrap">
                <table className="results-links-table">
                  <thead>
                    <tr>
                      <th>Link</th>
                      <th>Click share</th>
                      <th className="num">Unique clicks</th>
                      <th className="num">Total clicks</th>
                      <th className="num">Bot filtered</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.links.map((link) => {
                      const uniqueCount = includeAutomated
                        ? link.uniqueHumanClicks + link.uniqueBotClicks
                        : link.uniqueHumanClicks;
                      const totalCount = includeAutomated
                        ? link.totalHumanClicks + link.totalBotClicks
                        : link.totalHumanClicks;
                      const sharePct =
                        displayedClicked > 0
                          ? Math.min(
                              100,
                              Math.round(
                                (uniqueCount / displayedClicked) * 1000,
                              ) / 10,
                            )
                          : 0;
                      const isSelected = linkId === link.id;
                      return (
                        <tr
                          key={link.id}
                          className={isSelected ? "selected-row" : ""}
                        >
                          <td className="results-link-cell">
                            <div className="results-link-label">
                              <strong>{link.label}</strong>
                              {link.dynamicField && (
                                <span className="badge">Personalised</span>
                              )}
                            </div>
                            {link.dynamicField ? (
                              <span className="results-link-url">
                                {link.url}
                              </span>
                            ) : (
                              <a
                                className="results-link-url"
                                href={link.url}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {shortUrl(link.url)} <ExternalLink size={12} />
                              </a>
                            )}
                          </td>
                          <td className="results-bar-cell">
                            <div className="results-bar-track">
                              <div
                                className="results-bar-fill"
                                style={{ width: `${sharePct}%` }}
                              />
                            </div>
                            <span>{fmtPercent(sharePct)}</span>
                          </td>
                          <td className="num">
                            <strong>{uniqueCount.toLocaleString()}</strong>
                            <small>{fmtPercent(link.clickRate)}</small>
                          </td>
                          <td className="num">{totalCount.toLocaleString()}</td>
                          <td className="num">
                            {link.totalBotClicks > 0 ? (
                              <span className="badge amber">
                                {link.totalBotClicks.toLocaleString()}
                              </span>
                            ) : (
                              <span className="muted-dash">0</span>
                            )}
                          </td>
                          <td className="num">
                            <button
                              type="button"
                              className="button secondary small-btn"
                              disabled={uniqueCount === 0}
                              onClick={() => selectLinkFilter(link.id)}
                            >
                              <Filter size={13} /> Clickers
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {data.timeline.points.length > 0 && (
            <section className="card results-section">
              <div className="results-section-header">
                <div>
                  <h2>
                    <BarChart3 size={18} /> Engagement over time
                  </h2>
                  <p>
                    {data.timeline.granularity === "day" ? "Daily" : "Hourly"}{" "}
                    tracking events after send.
                  </p>
                </div>
                <div className="results-legend">
                  <span>
                    <i className="legend-dot human-open" /> Verified opens
                  </span>
                  <span>
                    <i className="legend-dot human-click" /> Verified clicks
                  </span>
                  {includeAutomated && (
                    <span>
                      <i className="legend-dot proxy-open" /> Apple MPP / bots
                    </span>
                  )}
                </div>
              </div>
              <div
                className="results-timeline"
                role="img"
                aria-label="Engagement timeline chart"
              >
                {data.timeline.points.map((point) => {
                  const openHeight =
                    (point.humanOpens / maxTimelineValue) * 100;
                  const clickHeight =
                    (point.humanClicks / maxTimelineValue) * 100;
                  const autoHeight = includeAutomated
                    ? ((point.proxyOpens + point.botClicks) /
                        maxTimelineValue) *
                      100
                    : 0;
                  const title = `${date(point.bucket)} · ${point.humanOpens} opens, ${point.humanClicks} clicks${point.proxyOpens ? `, ${point.proxyOpens} Apple MPP/proxy` : ""}${point.botClicks ? `, ${point.botClicks} bot clicks` : ""}`;
                  return (
                    <div
                      key={point.bucket}
                      className="results-timeline-bar"
                      title={title}
                    >
                      <div className="results-timeline-stack">
                        {autoHeight > 0 && (
                          <div
                            className="seg proxy-open"
                            style={{ height: `${Math.max(autoHeight, 3)}%` }}
                          />
                        )}
                        {openHeight > 0 && (
                          <div
                            className="seg human-open"
                            style={{ height: `${Math.max(openHeight, 3)}%` }}
                          />
                        )}
                        {clickHeight > 0 && (
                          <div
                            className="seg human-click"
                            style={{ height: `${Math.max(clickHeight, 4)}%` }}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          <section className="card results-section results-protection-card">
            <details>
              <summary>
                <div>
                  <strong>
                    Apple MPP &amp; Security Bot Filtering Details
                  </strong>
                  <span>
                    {totalFilteredEvents.toLocaleString()} automated event
                    {totalFilteredEvents === 1 ? "" : "s"} identified ·{" "}
                    {data.trackingHealth.appleIpFeedCount > 0
                      ? `${data.trackingHealth.appleIpFeedCount.toLocaleString()} official Apple egress IP ranges synced${data.trackingHealth.appleIpFeedFetchedAt ? ` (${date(data.trackingHealth.appleIpFeedFetchedAt)})` : ""}`
                      : "Using built-in Apple 17.0.0.0/8 & Private Relay ranges"}
                  </span>
                </div>
              </summary>
              <div className="results-protection-body">
                <div className="results-protection-grid">
                  <div>
                    <h3>How opens are verified</h3>
                    <ul>
                      <li>
                        <strong>Apple Mail Privacy Protection (MPP)</strong>{" "}
                        auto-fetches are detected via Apple&apos;s bare{" "}
                        <code>Mozilla/5.0</code> proxy signature, Apple&apos;s{" "}
                        <code>17.0.0.0/8</code> network, and Apple&apos;s
                        published iCloud Private Relay egress CIDR list, and
                        excluded from Verified Open Rate.
                      </li>
                      <li>
                        <strong>Click-confirmed opens</strong> (Constant Contact
                        method): if an Apple Mail or image-blocked recipient
                        clicks a verified link, they are upgraded to a Confirmed
                        Open.
                      </li>
                      <li>
                        <strong>Gmail &amp; Yahoo proxies</strong> fetch images
                        when a real user opens the email, so they remain counted
                        as Verified Opens unless flagged as prefetch or instant
                        bot traffic.
                      </li>
                    </ul>
                  </div>
                  <div>
                    <h3>How bot clicks are filtered</h3>
                    <ul>
                      <li>
                        <strong>Security gateways &amp; scanners</strong>{" "}
                        (Proofpoint, Mimecast, Barracuda, Microsoft Safe Links,
                        headless browsers, HTTP <code>HEAD</code> probes, and
                        prefetch headers) are filtered out without ever blocking
                        redirects.
                      </li>
                      <li>
                        <strong>Instant &amp; burst detection</strong> catches
                        clicks within 3 seconds of delivery, multi-link bursts
                        (2+ links within 3s or 3+ within 10s, retroactively
                        reclassifying the burst), and enterprise same-IP sweeps
                        across multiple recipients.
                      </li>
                      <li>
                        <strong>iCloud Private Relay Safari clicks</strong> are
                        preserved as human clicks so real iOS/macOS users are
                        never under-counted.
                      </li>
                    </ul>
                  </div>
                </div>

                {data.filtering.length > 0 && (
                  <div className="results-filter-signals">
                    <h3>Filtered signals in this campaign</h3>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Type</th>
                            <th>Signal</th>
                            <th className="num">Events</th>
                            <th className="num">Unique recipients</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.filtering.map((item, idx) => (
                            <tr
                              key={`${item.kind}-${item.classification}-${item.reason}-${idx}`}
                            >
                              <td>
                                <span className="badge">
                                  {item.kind === "open"
                                    ? item.classification === "apple_mpp"
                                      ? "Apple MPP open"
                                      : "Automated open"
                                    : "Bot click"}
                                </span>
                              </td>
                              <td>
                                {(item.reason && REASON_LABELS[item.reason]) ||
                                  item.reason ||
                                  item.classification}
                              </td>
                              <td className="num">
                                {item.events.toLocaleString()}
                              </td>
                              <td className="num">
                                {item.recipients.toLocaleString()}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                <div className="results-protection-footer">
                  <small>
                    Tip: Disable Resend&apos;s built-in domain open/click
                    rewriting to avoid double redirects, and enable Resend
                    webhooks for <code>email.delivered</code>,{" "}
                    <code>email.bounced</code>, <code>email.complained</code>,
                    and <code>contact.updated</code> on{" "}
                    <code>/api/webhooks/resend</code>.
                  </small>
                  <Button
                    variant="secondary"
                    busy={syncingApple}
                    onClick={() => void syncAppleRanges()}
                  >
                    <RefreshCw size={14} /> Sync Apple IP list
                  </Button>
                </div>
              </div>
            </details>
          </section>

          <section
            id="campaign-results-recipients"
            className="card results-section"
          >
            <div className="campaign-list-toolbar">
              <div
                className="campaign-filters"
                role="group"
                aria-label="Filter recipients"
              >
                {(
                  [
                    ["all", "All", summary.sent],
                    ["opened", "Opened", summary.opened],
                    ["clicked", "Clicked", summary.clicked],
                    ["apple_mpp", "Apple MPP proxy", summary.proxyOnlyOpened],
                    [
                      "not_opened",
                      "Not opened",
                      Math.max(
                        0,
                        summary.sent -
                          summary.opened -
                          summary.proxyOnlyOpened -
                          summary.bounced,
                      ),
                    ],
                    ["bounced", "Bounced", summary.bounced],
                    ["unsubscribed", "Unsubscribed", summary.unsubscribed],
                    ["bot_clicked", "Bot filtered", summary.botAnyClicked],
                  ] as const
                ).map(([key, label, count]) => (
                  <button
                    key={key}
                    type="button"
                    className={filter === key ? "selected" : ""}
                    aria-pressed={filter === key}
                    onClick={() => {
                      setFilter(key);
                      setPage(1);
                    }}
                  >
                    {label}
                    <span>{count.toLocaleString()}</span>
                  </button>
                ))}
              </div>
              <div className="search-box">
                <Search size={16} />
                <input
                  aria-label="Search recipients"
                  placeholder="Search recipient name or email…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
            </div>

            {activeLink && (
              <div className="results-active-link-chip">
                <span>
                  Filtered to clickers of <strong>{activeLink.label}</strong> (
                  {shortUrl(activeLink.url)})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setLinkId("");
                    setPage(1);
                  }}
                  aria-label="Clear link filter"
                >
                  <X size={14} /> Clear link filter
                </button>
              </div>
            )}

            {loadingRecipients && !recipients ? (
              <Loading />
            ) : !recipients?.recipients.length ? (
              <Empty title="No matching recipients" />
            ) : (
              <>
                <div className="table-wrap">
                  <table className="results-recipients-table">
                    <thead>
                      <tr>
                        <th>Recipient</th>
                        <th>Delivery</th>
                        <th>Open status</th>
                        <th>Clicks &amp; links</th>
                        <th>Last activity</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recipients.recipients.map((row) => (
                        <tr key={row.email}>
                          <td>
                            <div className="results-recipient-name">
                              {row.personId ? (
                                <Link href={`/contacts/${row.personId}`}>
                                  {row.name || row.email}
                                </Link>
                              ) : (
                                <strong>{row.name || row.email}</strong>
                              )}
                              {row.name && <small>{row.email}</small>}
                            </div>
                          </td>
                          <td>
                            {row.bouncedAt ? (
                              <span
                                className="badge red"
                                title={row.bounceDetail || undefined}
                              >
                                Bounced
                                {row.bounceType ? ` (${row.bounceType})` : ""}
                              </span>
                            ) : row.complainedAt ? (
                              <span className="badge red">Spam complaint</span>
                            ) : row.unsubscribedAt ? (
                              <span className="badge amber">Unsubscribed</span>
                            ) : row.deliveredAt ? (
                              <span className="badge green">Delivered</span>
                            ) : (
                              <span className="badge">{row.status}</span>
                            )}
                            {row.bounceDetail && (
                              <small className="results-cell-sub">
                                {row.bounceDetail}
                              </small>
                            )}
                          </td>
                          <td>
                            {row.openedAt ? (
                              <>
                                <span className="badge green">
                                  {row.openSource === "inferred_click"
                                    ? "Confirmed via click"
                                    : "Opened"}
                                </span>
                                <small className="results-cell-sub">
                                  {date(row.openedAt)}
                                  {row.openCount > 1
                                    ? ` · ${row.openCount}×`
                                    : ""}
                                </small>
                              </>
                            ) : row.proxyOpenedAt ? (
                              <>
                                <span className="badge amber">
                                  Apple MPP / proxy
                                </span>
                                <small className="results-cell-sub">
                                  {date(row.proxyOpenedAt)}
                                  {row.proxyOpenCount > 1
                                    ? ` · ${row.proxyOpenCount}×`
                                    : ""}
                                </small>
                              </>
                            ) : (
                              <span className="muted-dash">Not opened</span>
                            )}
                          </td>
                          <td>
                            {row.clickedLinks.length > 0 ? (
                              <div className="results-clicked-pills">
                                {row.clickedLinks.map((item) => (
                                  <button
                                    key={item.linkId}
                                    type="button"
                                    className="results-clicked-pill"
                                    title={`${item.url} (${date(item.firstClickedAt)})`}
                                    onClick={() =>
                                      selectLinkFilter(item.linkId)
                                    }
                                  >
                                    {item.label}
                                    {item.clicks > 1 ? ` ×${item.clicks}` : ""}
                                  </button>
                                ))}
                              </div>
                            ) : row.botClickCount > 0 ? (
                              <span className="badge amber">
                                {row.botClickCount} bot click
                                {row.botClickCount === 1 ? "" : "s"} filtered
                              </span>
                            ) : (
                              <span className="muted-dash">—</span>
                            )}
                          </td>
                          <td>
                            {row.lastEventAt
                              ? date(row.lastEventAt)
                              : row.deliveredAt
                                ? date(row.deliveredAt)
                                : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {recipients.pages > 1 && (
                  <div className="results-pagination">
                    <span>
                      Showing {(recipients.page - 1) * recipients.pageSize + 1}–
                      {Math.min(
                        recipients.page * recipients.pageSize,
                        recipients.total,
                      )}{" "}
                      of {recipients.total.toLocaleString()}
                    </span>
                    <div>
                      <Button
                        variant="secondary"
                        disabled={page <= 1 || loadingRecipients}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                      >
                        Previous
                      </Button>
                      <Button
                        variant="secondary"
                        disabled={page >= recipients.pages || loadingRecipients}
                        onClick={() =>
                          setPage((p) => Math.min(recipients.pages, p + 1))
                        }
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}
