"use client";
import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Check,
  ExternalLink,
  KeyRound,
  Play,
  RefreshCw,
  ShieldCheck,
  Unplug,
} from "lucide-react";
import { api, Badge, Button, Copy, Heading, Loading, Notice } from "./common";
import { useDate } from "./time-zone";
import { MirrorFieldImport } from "./mirror-field-import";
import type { FieldBackfill } from "@/lib/mirror-field-input";
import { FieldBrowser } from "./field-browser";
import { ContactQueryBuilder } from "./query-builder";
import type { QueryGroup } from "@/lib/query-builder";
import { AiProviderSettings } from "./ai-provider-settings";
type Connection = {
  provider: string;
  clientId: string;
  hasSecret: boolean;
  loginUrl: string;
  connected: boolean;
  label?: string;
  externalId?: string;
  instanceUrl?: string;
  checkedAt?: string;
  error?: string;
  callbackUrl: string;
  writeback?: {
    enabled: boolean;
    field: string;
    scanning?: boolean;
    lastRunAt?: string;
    lastCompletedAt?: string;
    error?: string;
    counts: Record<string, number>;
    recent?: {
      contactId: string;
      email: string;
      optOutAt: string;
      status: string;
      salesforceId?: string;
      error?: string;
    }[];
  };
};
type MailgunStatus = {
  configured: boolean;
  domains: { name: string; status: string; sending: boolean }[];
  hasMore: boolean;
};
type MirrorStatus = {
  enabled: boolean;
  fields: string[];
  exclusions: QueryGroup;
  phase: string;
  backfill?: FieldBackfill | null;
  fieldQuery?: string;
  processed?: number;
  total?: number;
  lastCompletedAt?: string | null;
  lastFullCount?: number | null;
  error?: string | null;
  schedulerReady: boolean;
};
export function Connections() {
  const [rows, setRows] = useState<Connection[] | null>(null),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const load = () =>
    api("connections")
      .then(setRows)
      .catch((e) => setError(e.message));
  useEffect(() => {
    void load();
    const params = new URLSearchParams(window.location.search);
    setError(params.get("error") || "");
    if (params.has("connected"))
      setMessage(
        "Account authorized. Check campaign access below if you reauthorized Constant Contact.",
      );
    window.history.replaceState(null, "", "/connections");
  }, []);
  return (
    <>
      <Heading title="Connections" />
      <Notice message={error} />
      <Notice message={message} success />
      {!rows ? (
        <Loading />
      ) : (
        <div className="connection-grid">
          <ContactMirrorCard
            salesforceConnected={rows.some(
              (row) => row.provider === "salesforce" && row.connected,
            )}
          />
          {rows.map((row) => (
            <ConnectionCard key={row.provider} row={row} refresh={load} />
          ))}
          <MailgunCard />
          <FunraisinCard />
          <AiProviderSettings />
        </div>
      )}
      <div className="info-strip">
        <KeyRound size={19} />
        <div>
          <strong>Credentials</strong>
          <p>
            Application secrets and authorization tokens are encrypted and
            available only to the signed-in account.
          </p>
        </div>
      </div>
    </>
  );
}
function FunraisinCard() {
  const [status, setStatus] = useState<{
    configured: boolean;
    currentYearOnly: boolean;
    historicalComplete: boolean;
    schedulerReady: boolean;
    nextCheckAt?: string | null;
    status: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load(currentYearOnly?: boolean) {
    setBusy(true);
    setError("");
    try {
      setStatus(
        await api(
          "funraisin/sync",
          currentYearOnly === undefined ? "GET" : "PUT",
          currentYearOnly === undefined ? undefined : { currentYearOnly },
        ),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  return (
    <section className="card connection-card">
      <div className="connection-card-top">
        <span className="provider-logo">fr</span>
        <Badge tone={status?.configured ? "green" : ""}>
          {status?.configured ? "Configured" : "Not configured"}
        </Badge>
      </div>
      <h2>Funraisin</h2>
      <Notice message={error} />
      {!status ? (
        !error && <Loading />
      ) : (
        <div className="connected-details">
          <p role="status">{status.status}</p>
          {!status.configured && (
            <p>
              Set FUNRAISIN_BASE_URL and FUNRAISIN_API_KEY on the server to
              connect Funraisin.
            </p>
          )}
          {!status.schedulerReady && (
            <p>Set CRON_SECRET to allow scheduled syncs.</p>
          )}
          <label className="consent-check">
            <input
              type="checkbox"
              role="switch"
              checked={status.currentYearOnly}
              disabled={busy}
              onChange={(e) => void load(e.target.checked)}
            />
            Sync current year’s event data on daily sync
          </label>
          <p>
            The initial import always includes all years. When enabled, later
            daily syncs refresh registrations, teams and donations only for
            events dated in the current year, using the workspace time zone.
            Older event data stays available. Events without a date are
            excluded.
          </p>
          <p>
            The event catalog is checked for new events, and shared participant
            profiles refresh from recent changes. Turn this off to refresh
            changes across all years and reconcile all records weekly. Changes
            apply after the current sync finishes.
          </p>
          {!status.historicalComplete && (
            <p>
              The all-years import must finish before current-year daily syncs
              begin.
            </p>
          )}
          <Button variant="ghost" busy={busy} onClick={() => void load()}>
            <RefreshCw size={15} /> Refresh status
          </Button>
        </div>
      )}
    </section>
  );
}
function ContactMirrorCard({
  salesforceConnected,
}: {
  salesforceConnected: boolean;
}) {
  const date = useDate();
  const [status, setStatus] = useState<MirrorStatus | null>(null);
  const [fields, setFields] = useState<string[]>([]);
  const [exclusions, setExclusions] = useState<QueryGroup>({
    conjunction: "AND",
    items: [],
  });
  const [exclusionsValid, setExclusionsValid] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState("");
  async function load() {
    const next = await api("contact-mirror");
    setError("");
    setStatus(next);
    setFields(next.fields);
    setExclusions(next.exclusions);
  }
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, []);
  async function action(method: string, path: string, data?: unknown) {
    setBusy(true);
    setError("");
    try {
      setReceipt("");
      const next = await api(path, method, data);
      setStatus(next);
      if (path.endsWith("/fields")) setFields(next.fields);
      if (path.endsWith("/exclusions")) setExclusions(next.exclusions);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const changed =
    status &&
    (JSON.stringify(fields) !== JSON.stringify(status.fields) ||
      JSON.stringify(exclusions) !== JSON.stringify(status.exclusions));
  const started =
    status &&
    (status.lastFullCount != null ||
      status.lastCompletedAt ||
      status.processed);
  const scanning = status && status.enabled && status.phase !== "idle";
  const progress = status?.total
    ? Math.min(100, Math.round(((status.processed || 0) / status.total) * 100))
    : 0;
  const phaseLabel: Record<string, string> = {
    bootstrap: "Importing Contacts",
    backfill: "Importing new field values",
    changes: "Updating Contacts",
    excluded: "Applying exclusions",
    deletions: "Automatic sync is on",
    waiting_deletions: "Automatic sync is on",
    idle: "Waiting for next update",
  };
  return (
    <section className="card connection-card mirror-card">
      <div className="mirror-card-head">
        <div className="mirror-card-title">
          <span className="provider-logo salesforce">sf</span>
          <div>
            <h2>Salesforce Contact mirror</h2>
            <p>Copies selected Contact fields into this workspace.</p>
          </div>
        </div>
        <Badge tone={status?.enabled ? "green" : ""}>
          {status?.enabled ? "On" : started ? "Paused" : "Off"}
        </Badge>
      </div>
      <Notice message={error || status?.error || ""} />
      <Notice message={receipt} success />
      {status ? (
        <>
          <div className="mirror-main">
            <div className="mirror-state" role="status">
              <strong>
                {status.enabled
                  ? phaseLabel[status.phase] || "Syncing Contacts"
                  : changed
                    ? "Save settings to continue"
                    : !salesforceConnected
                      ? "Connect Salesforce to start"
                      : started
                        ? "Sync paused"
                        : "Ready to start"}
              </strong>
              {scanning && status.backfill ? (
                <span>
                  {(status.processed || 0).toLocaleString()} Contacts checked
                </span>
              ) : scanning && status.total ? (
                <>
                  <span>
                    {(status.processed || 0).toLocaleString()} of{" "}
                    {status.total.toLocaleString()} Contacts · {progress}%
                  </span>
                  <div
                    className="progress-track"
                    role="progressbar"
                    aria-label="Contact sync progress"
                    aria-valuenow={status.processed || 0}
                    aria-valuemin={0}
                    aria-valuemax={status.total}
                  >
                    <div style={{ width: `${progress}%` }} />
                  </div>
                </>
              ) : status.lastCompletedAt ? (
                <span>Last completed {date(status.lastCompletedAt)}</span>
              ) : status.enabled ? null : !salesforceConnected ? (
                <span>Use the Salesforce card below to connect.</span>
              ) : (
                <span>
                  {started
                    ? "Resume sync after editing fields."
                    : "Start the mirror to copy Contacts from Salesforce."}
                </span>
              )}
            </div>
            <div className="mirror-actions">
              <Button
                variant={status.enabled ? "secondary" : ""}
                busy={busy}
                disabled={
                  !status.enabled &&
                  (!salesforceConnected || changed || !exclusionsValid)
                }
                onClick={() =>
                  void action("PUT", "contact-mirror", {
                    enabled: !status.enabled,
                  })
                }
              >
                {status.enabled
                  ? "Pause sync"
                  : status.backfill
                    ? "Pull fields from Salesforce"
                    : started
                      ? "Resume sync"
                      : "Start sync"}
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => void load().catch((e) => setError(e.message))}
              >
                <RefreshCw size={15} /> Refresh
              </Button>
            </div>
          </div>
          {!status.schedulerReady && (
            <p className="mirror-hint">
              Automatic updates are not set up. Ask your system administrator to
              enable scheduling.
            </p>
          )}
          {!status.enabled && status.backfill && status.fieldQuery && (
            <MirrorFieldImport
              key={status.backfill.id}
              job={status.backfill}
              query={status.fieldQuery}
              finish={async (message) => {
                await load();
                setReceipt(message);
              }}
              busy={busy}
              setBusy={setBusy}
            />
          )}
          <details className="mirror-settings">
            <summary>
              Fields and exclusions
              <span>
                {status.fields.length} extra{" "}
                {status.fields.length === 1 ? "field" : "fields"} ·{" "}
                {status.exclusions.items.length
                  ? "Exclusions on"
                  : "No exclusions"}
              </span>
            </summary>
            <div className="mirror-settings-body">
              {status.enabled || status.backfill ? (
                <>
                  <p className="mirror-hint">
                    {status.backfill
                      ? "Finish the field import to change settings."
                      : "Pause sync to change these settings."}
                  </p>
                  {status.fields.length ? (
                    <ul className="mirror-field-list">
                      {status.fields.map((field) => (
                        <li key={field}>{field}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mirror-hint">No extra fields selected.</p>
                  )}
                </>
              ) : (
                <>
                  <FieldBrowser
                    selected={fields}
                    onChange={setFields}
                    contactOnly
                  />
                  <Button
                    variant="secondary"
                    busy={busy}
                    disabled={
                      JSON.stringify(fields) === JSON.stringify(status.fields)
                    }
                    onClick={() =>
                      void action("PUT", "contact-mirror/fields", { fields })
                    }
                  >
                    Save fields
                  </Button>
                  <ContactQueryBuilder
                    initialRules={status.exclusions}
                    onRulesChange={setExclusions}
                    onValidityChange={setExclusionsValid}
                    mirrorOnly
                    title="Exclude Contacts"
                    description="Matching Contacts are left out of this copy."
                  />
                  <Button
                    variant="secondary"
                    busy={busy}
                    disabled={
                      !exclusionsValid ||
                      JSON.stringify(exclusions) ===
                        JSON.stringify(status.exclusions)
                    }
                    onClick={() =>
                      void action("PUT", "contact-mirror/exclusions", {
                        rules: exclusions,
                      })
                    }
                  >
                    Save exclusions
                  </Button>
                  <p className="mirror-hint">
                    After a completed sync, adding fields lets you pull their
                    values or upload a Workbench CSV. Removing fields or
                    changing exclusions starts a full scan.
                  </p>
                </>
              )}
            </div>
          </details>
        </>
      ) : (
        !error && <Loading />
      )}
    </section>
  );
}
function MailgunCard() {
  const [status, setStatus] = useState<MailgunStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function check() {
    setBusy(true);
    setError("");
    try {
      setStatus(await api("mailgun/status"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void check();
  }, []);
  return (
    <section className="card connection-card">
      <div className="connection-card-top">
        <span className="provider-logo mailgun">mg</span>
        <Badge
          tone={
            status?.domains.some(
              (domain) => domain.status === "verified" && domain.sending,
            )
              ? "green"
              : ""
          }
        >
          {error
            ? "Check failed"
            : status?.configured
              ? "Key configured"
              : "Not configured"}
        </Badge>
      </div>
      <h2>Mailgun</h2>
      <p className="card-description">
        Verified sending domains are checked here. Marketing campaigns route
        through <code>news.*</code> domains and service/auth emails route
        through <code>service.*</code> domains.
      </p>
      <Notice message={error} />
      {!status && !error ? <Loading /> : null}
      {status?.configured ? (
        <div className="connected-details">
          {status.domains.length ? (
            status.domains.map((domain) => (
              <p key={domain.name}>
                <strong>{domain.name}</strong> · {domain.status} · sending{" "}
                {domain.sending ? "enabled" : "disabled"}
              </p>
            ))
          ) : (
            <p>No sending domains are configured in Mailgun.</p>
          )}
          {status.hasMore && (
            <small>More domains are available in the Mailgun dashboard.</small>
          )}
          <small>
            Webhook URL: <code>/api/webhooks/mailgun</code>
          </small>
          <Button variant="secondary" busy={busy} onClick={() => void check()}>
            <RefreshCw size={16} /> Check again
          </Button>
        </div>
      ) : (
        <div className="connected-details">
          {status && (
            <p>
              Create a Mailgun Developer API key, then set{" "}
              <code>MAILGUN_API_KEY</code> and{" "}
              <code>MAILGUN_WEBHOOK_SIGNING_KEY</code> in your local and Vercel
              environment variables.
            </p>
          )}
          <Button variant="secondary" busy={busy} onClick={() => void check()}>
            <RefreshCw size={16} /> Check connection
          </Button>
        </div>
      )}
    </section>
  );
}
function ConnectionCard({
  row,
  refresh,
}: {
  row: Connection;
  refresh: () => Promise<void>;
}) {
  const date = useDate();
  const sf = row.provider === "salesforce";
  const [clientId, setClientId] = useState(row.clientId),
    [secret, setSecret] = useState(""),
    [loginUrl, setLoginUrl] = useState(row.loginUrl),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  useEffect(() => {
    setClientId(row.clientId);
    setLoginUrl(row.loginUrl);
  }, [row.clientId, row.loginUrl]);
  async function action(name: string, fn: () => Promise<any>) {
    setBusy(name);
    setError("");
    setMessage("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function authorize() {
    const data = await api(`oauth/${row.provider}/start`, "POST");
    window.location.assign(data.url);
  }
  return (
    <section className="card connection-card">
      <div className="connection-card-top">
        <span className={`provider-logo ${row.provider}`}>
          {sf ? "sf" : "cc"}
        </span>
        <Badge tone={row.connected ? "green" : ""}>
          {row.connected
            ? "Connected"
            : row.hasSecret
              ? "Ready to authorize"
              : "Not connected"}
        </Badge>
      </div>
      <h2>{sf ? "Salesforce" : "Constant Contact"}</h2>
      <Notice message={error || row.error || ""} />
      <Notice message={message} success />
      {row.connected ? (
        <div className="connected-details">
          <span className="connected-check">
            <Check size={18} /> Account authorized
          </span>
          <strong>{row.label}</strong>
          <code>{row.externalId}</code>
          {row.instanceUrl && <small>{row.instanceUrl}</small>}
          <small>Last verified {date(row.checkedAt)}</small>
          <div className="button-row">
            <Button
              variant="secondary"
              busy={busy === "test"}
              disabled={!!busy}
              onClick={() =>
                action("test", async () => {
                  await api(`connections/${row.provider}/test`, "POST");
                  setMessage("Connection verified.");
                })
              }
            >
              <RefreshCw size={16} />
              Test connection
            </Button>
            <Button
              variant="ghost"
              disabled={!!busy}
              onClick={() =>
                action("disconnect", () =>
                  api(`connections/${row.provider}`, "DELETE"),
                )
              }
            >
              <Unplug size={16} />
              Disconnect
            </Button>
            {!sf && (
              <>
                <Button
                  variant="secondary"
                  busy={busy === "campaign"}
                  disabled={!!busy}
                  onClick={() =>
                    action("campaign", async () => {
                      await api("constant-contact/campaign-access");
                      setMessage("Campaign access verified.");
                    })
                  }
                >
                  Check campaign access
                </Button>
                <Button
                  variant="secondary"
                  busy={busy === "reauthorize"}
                  disabled={!!busy}
                  onClick={() => action("reauthorize", authorize)}
                >
                  Reauthorize <ArrowUpRight size={16} />
                </Button>
              </>
            )}
          </div>
          {sf && row.writeback && (
            <div className="writeback-settings">
              <div className="writeback-title">
                <span>
                  <ShieldCheck size={17} />
                  <strong>Unsubscribe writeback</strong>
                </span>
                <Badge tone={row.writeback.enabled ? "green" : ""}>
                  {row.writeback.enabled ? "Active" : "Off"}
                </Badge>
              </div>
              <p>
                Sets <code>{row.writeback.field}</code> to true for Constant
                Contact unsubscribes previously sent by MitoNews. It never
                clears an opt-out.
              </p>
              <Notice message={row.writeback.error || ""} />
              {row.writeback.enabled ? (
                <>
                  <small>
                    Last checked {date(row.writeback.lastRunAt)} · Last complete
                    scan {date(row.writeback.lastCompletedAt)}
                  </small>
                  <div className="writeback-counts">
                    <span>
                      <strong>
                        {(row.writeback.counts.written || 0) +
                          (row.writeback.counts.already_opted_out || 0)}
                      </strong>
                      updated or already opted out
                    </span>
                    <span>
                      <strong>{row.writeback.counts.pending || 0}</strong>
                      pending
                    </span>
                    <span>
                      <strong>
                        {(row.writeback.counts.failed || 0) +
                          (row.writeback.counts.unmatched || 0) +
                          (row.writeback.counts.ambiguous || 0)}
                      </strong>
                      needs review
                    </span>
                  </div>
                  <div className="button-row">
                    <Button
                      variant="secondary"
                      busy={busy === "writeback-run"}
                      disabled={!!busy}
                      onClick={() =>
                        action("writeback-run", async () => {
                          await api("unsubscribe-sync/run", "POST");
                          setMessage("Unsubscribe check completed.");
                        })
                      }
                    >
                      <Play size={15} /> Run now
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={!!busy}
                      onClick={() =>
                        action("writeback-retry", async () => {
                          const result = await api(
                            "unsubscribe-sync/retry",
                            "POST",
                          );
                          setMessage(
                            `${result.retried} unresolved unsubscribe${result.retried === 1 ? "" : "s"} queued to retry.`,
                          );
                        })
                      }
                    >
                      Retry unresolved
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={!!busy}
                      onClick={() =>
                        action("writeback-disable", () =>
                          api("unsubscribe-sync", "PUT", { enabled: false }),
                        )
                      }
                    >
                      Turn off
                    </Button>
                  </div>
                  {!!row.writeback.recent?.length && (
                    <details className="writeback-events">
                      <summary>Recent unsubscribe results</summary>
                      {row.writeback.recent.map((event) => (
                        <p key={event.contactId}>
                          <span>{event.email}</span>
                          <Badge
                            tone={
                              ["written", "already_opted_out"].includes(
                                event.status,
                              )
                                ? "green"
                                : event.status === "pending"
                                  ? ""
                                  : "amber"
                            }
                          >
                            {event.status.replaceAll("_", " ")}
                          </Badge>
                          {event.error && <small>{event.error}</small>}
                        </p>
                      ))}
                    </details>
                  )}
                </>
              ) : (
                <p>
                  Constant Contact polling is intentionally off during the
                  replacement. Use Suppressions for CSV imports; Salesforce
                  two-way opt-out sync is the next consent milestone.
                </p>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          <details className="setup-guide" open={!row.hasSecret}>
            <summary>
              Application setup instructions <ExternalLink size={13} />
            </summary>
            <ol>
              {sf ? (
                <>
                  <li>
                    In production Salesforce Setup, create an{" "}
                    <strong>External Client App</strong>.
                  </li>
                  <li>
                    Add the callback below. Enable OAuth with the{" "}
                    <strong>api</strong>, <strong>openid</strong>, and{" "}
                    <strong>refresh_token / offline_access</strong> scopes.
                  </li>
                  <li>
                    Leave every <strong>Flow Enablement</strong> option off. In{" "}
                    <strong>Security</strong>, require the secret for Web Server
                    and Refresh Token flows, require PKCE, and enable Refresh
                    Token Rotation. Leave JWT access tokens and the
                    refresh-token IP allowlist off.
                  </li>
                  <li>
                    Create the app. In <strong>Policies</strong>, choose{" "}
                    <strong>Admin approved users are pre-authorized</strong> and
                    assign the permission set for your integration user.
                  </li>
                  <li>
                    Copy the consumer key and secret here, then authorize a user
                    with API access and read access to the required contacts,
                    related objects, fields, reports, and report folders.
                  </li>
                </>
              ) : (
                <>
                  <li>
                    Create an app in the{" "}
                    <a
                      href="https://app.constantcontact.com/pages/dma/portal/"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Constant Contact developer portal
                    </a>
                    .
                  </li>
                  <li>
                    Add the callback below and copy its API key and client
                    secret here.
                  </li>
                  <li>
                    Authorize the account with contacts, campaigns,
                    account-read, and offline access. The user needs campaign
                    read permission. New private apps must be authorized by
                    their creator.
                  </li>
                </>
              )}
            </ol>
          </details>
          <div className="callback">
            <small>OAUTH CALLBACK URL</small>
            <div>
              <code>{row.callbackUrl}</code>
              <Copy value={row.callbackUrl} />
            </div>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void action("save", async () => {
                await api(`connections/${row.provider}`, "PUT", {
                  clientId,
                  clientSecret: secret || undefined,
                  loginUrl,
                });
                setSecret("");
                setMessage("Credentials saved. Connect your account below.");
              });
            }}
          >
            {sf && (
              <label>
                Salesforce login URL
                <input
                  value={loginUrl}
                  onChange={(e) => setLoginUrl(e.target.value)}
                  required
                  placeholder="https://login.salesforce.com"
                />
                <small>
                  Use production, your My Domain, or https://test.salesforce.com
                  for a sandbox.
                </small>
              </label>
            )}
            <label>
              {sf ? "Consumer key" : "API key / client ID"}
              <input
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                required
                autoComplete="off"
              />
            </label>
            <label>
              Client secret
              <input
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                required={!row.hasSecret}
                autoComplete="new-password"
                placeholder={
                  row.hasSecret ? "Saved securely · leave blank to keep" : ""
                }
              />
            </label>
            <div className="button-row">
              <Button
                type="submit"
                variant="secondary"
                busy={busy === "save"}
                disabled={!!busy}
              >
                Save credentials
              </Button>
              <Button
                type="button"
                disabled={
                  !row.hasSecret ||
                  !!busy ||
                  clientId !== row.clientId ||
                  loginUrl !== row.loginUrl ||
                  !!secret
                }
                busy={busy === "connect"}
                onClick={() => action("connect", authorize)}
              >
                Connect account
                <ArrowUpRight size={16} />
              </Button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}
