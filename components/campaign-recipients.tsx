"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  FileUp,
  Plus,
  Search,
  Send,
  X,
  XCircle,
} from "lucide-react";
import type { QueryGroup } from "../lib/query-builder";
import { scheduledLocalTime } from "../lib/time-zone";
import { api, Button, Loading, Notice } from "./common";
import { useDate, useTimeZone } from "./time-zone";
import { ContactQueryBuilder } from "./query-builder";

type Audience = {
  id: string;
  name: string;
  fields: string[];
  exclusionAudienceIds: string[];
  snapshot: null | { processed: number; finishedAt: string };
};
type Counts = {
  source: number;
  duplicates: number;
  optedOut: number;
  excluded: number;
  fieldExcluded: number;
  manuallyExcluded?: number;
  suppressed: number;
  deliveryBlocked?: number;
  categoryMissing?: number;
  preferenceExcluded?: number;
  marketingOptOutsIncluded?: number;
  recipients: number;
};
type SendState = {
  id: string;
  status: string;
  counts: Partial<Counts>;
  error: string | null;
  scheduledAt: string | null;
  finishedAt: string | null;
};
type Review = {
  serviceNotice: boolean;
  audienceIds: string[];
  exclusionAudienceIds: string[];
  manualExclusions: string[];
  exclusionRules: QueryGroup;
  preferenceCategoryId: string | null;
  preferenceExclusionIds: string[];
  preferenceCategories: { id: string; title: string }[];
  audiences: Audience[];
  send: SendState | null;
  audienceFreshnessDays: number;
};

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const working = new Set([
  "refreshing",
  "pending",
  "importing",
  "ready",
  "sending",
]);
const emptyRules: QueryGroup = { conjunction: "AND", items: [] };

function parseEmails(value: string) {
  const tokens = value
    .split(/[\s,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const invalid = tokens.filter((item) => !emailPattern.test(item));
  return {
    emails: [
      ...new Set(
        tokens
          .filter((item) => emailPattern.test(item))
          .map((item) => item.toLowerCase()),
      ),
    ],
    invalid,
  };
}

function AudiencePicker({
  title,
  description,
  optional = false,
  audiences,
  selected,
  blocked,
  onAdd,
  onRemove,
}: {
  title: string;
  description: string;
  optional?: boolean;
  audiences: Audience[];
  selected: string[];
  blocked: string[];
  onAdd: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const date = useDate();
  const [search, setSearch] = useState("");
  const chosen = selected.flatMap((id) => {
    const audience = audiences.find((item) => item.id === id);
    return audience ? [audience] : [];
  });
  const matches = audiences
    .filter(
      (audience) =>
        !selected.includes(audience.id) &&
        !blocked.includes(audience.id) &&
        audience.name.toLowerCase().includes(search.trim().toLowerCase()),
    )
    .slice(0, 20);

  return (
    <div className="audience-picker">
      <h3>
        {title} {optional && <small>Optional</small>}
      </h3>
      <p>{description}</p>
      <div className="audience-chips">
        {chosen.map((audience) => (
          <span key={audience.id}>
            <span>
              <strong>{audience.name}</strong>
              <small>
                {audience.snapshot
                  ? `${audience.snapshot.processed.toLocaleString()} in snapshot`
                  : "No completed snapshot"}
              </small>
            </span>
            <button
              type="button"
              aria-label={`Remove ${audience.name}`}
              onClick={() => onRemove(audience.id)}
            >
              <X size={14} />
            </button>
          </span>
        ))}
        {!chosen.length && (
          <p className="audience-empty">
            {optional ? "No audiences excluded" : "No audiences selected"}
          </p>
        )}
      </div>
      <div className="audience-search">
        <div className="search-box">
          <Search size={16} />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={
              optional
                ? "Find an audience to exclude…"
                : "Find an audience to send to…"
            }
            aria-label={
              optional
                ? "Search audiences to exclude"
                : "Search audiences to send to"
            }
          />
        </div>
        <div
          className="audience-results"
          role="group"
          aria-label="Available audiences"
        >
          {matches.map((audience) => (
            <button
              type="button"
              key={audience.id}
              disabled={!audience.snapshot}
              aria-label={`Add ${audience.name} to ${optional ? "exclusions" : "recipients"}`}
              onClick={() => {
                onAdd(audience.id);
                setSearch("");
              }}
            >
              <span>
                <strong>{audience.name}</strong>
                <small>
                  {audience.snapshot
                    ? `${audience.snapshot.processed.toLocaleString()} in snapshot · ${date(audience.snapshot.finishedAt)}`
                    : "Pull this audience from Salesforce first"}
                </small>
              </span>
              <Plus size={15} />
            </button>
          ))}
          {!matches.length && <p>No matching available audiences.</p>}
        </div>
      </div>
    </div>
  );
}

export function CampaignRecipients({ id }: { id: string }) {
  const date = useDate();
  const { timeZone } = useTimeZone();
  const [review, setReview] = useState<Review | null>(null);
  const [included, setIncluded] = useState<string[]>([]);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [manual, setManual] = useState("");
  const [rules, setRules] = useState<QueryGroup>(emptyRules);
  const [preferenceCategoryId, setPreferenceCategoryId] = useState<
    string | null
  >(null);
  const [preferenceExclusionIds, setPreferenceExclusionIds] = useState<
    string[]
  >([]);
  const [rulesValid, setRulesValid] = useState(true);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [counting, setCounting] = useState(false);
  const [sending, setSending] = useState(false);
  const [schedule, setSchedule] = useState(false);
  const [sendAt, setSendAt] = useState("");
  const [refreshBeforeSend, setRefreshBeforeSend] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const data: Review = await api(`campaigns/${id}/review`);
    setReview(data);
    setIncluded(data.audienceIds);
    setExcluded(data.exclusionAudienceIds);
    setManual(data.manualExclusions.join("\n"));
    setRules(data.exclusionRules || emptyRules);
    setPreferenceCategoryId(data.preferenceCategoryId);
    setPreferenceExclusionIds(data.preferenceExclusionIds);
    const saved = data.send?.counts;
    if (saved && typeof saved.recipients === "number")
      setCounts(saved as Counts);
    return data;
  }, [id]);

  useEffect(() => {
    load().catch((cause) => setError(cause.message));
  }, [load]);

  const parsed = useMemo(() => parseEmails(manual), [manual]);
  const inheritedExclusions = useMemo(
    () => [
      ...new Set(
        review?.audiences
          .filter((audience) => included.includes(audience.id))
          .flatMap((audience) => audience.exclusionAudienceIds) ?? [],
      ),
    ],
    [included, review?.audiences],
  );
  const allowedFields = useMemo(() => {
    const selected =
      review?.audiences.filter((audience) => included.includes(audience.id)) ||
      [];
    const captured = new Set(
      selected[0]?.fields.filter((field) => !field.includes(".")) || [],
    );
    for (const field of captured)
      if (selected.some((audience) => !audience.fields.includes(field)))
        captured.delete(field);
    return [
      "Email",
      "FirstName",
      "LastName",
      "HasOptedOutOfEmail",
      ...captured,
    ];
  }, [included, review?.audiences]);
  const rulesKey = JSON.stringify(rules);
  const locked = !!review?.send;
  let freshnessTime = Date.now();
  if (schedule && sendAt) {
    try {
      freshnessTime = scheduledLocalTime(sendAt, timeZone).getTime();
    } catch {
      // The send form validates incomplete or invalid local times on submit.
    }
  }

  useEffect(() => {
    if (!review || locked) return;
    if (included.length > 0 && (parsed.invalid.length || !rulesValid)) {
      setCounts(null);
      setCounting(false);
      return;
    }
    let cancelled = false;
    setCounts(null);
    setCounting(true);
    const timer = window.setTimeout(
      () => {
        setError("");
        api(`campaigns/${id}/recipients`, "POST", {
          audienceIds: included,
          exclusionAudienceIds: excluded,
          manualExclusions: parsed.emails,
          exclusionRules: rules,
          preferenceCategoryId,
          preferenceExclusionIds,
        })
          .then((next) => {
            if (!cancelled) setCounts(next);
          })
          .catch((cause) => {
            if (!cancelled) setError(cause.message);
          })
          .finally(() => {
            if (!cancelled) setCounting(false);
          });
      },
      included.length ? 450 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    excluded,
    id,
    included,
    locked,
    parsed.emails.join("\n"),
    parsed.invalid.length,
    review,
    rulesKey,
    rulesValid,
    preferenceCategoryId,
    preferenceExclusionIds,
  ]);

  useEffect(() => {
    if (!review?.send || !working.has(review.send.status)) return;
    if (review.send.status === "refreshing" && review.send.error) return;
    if (
      review.send.status === "refreshing" &&
      review.send.scheduledAt &&
      new Date(review.send.scheduledAt).getTime() - Date.now() > 3 * 3_600_000
    )
      return;
    const timer = window.setTimeout(async () => {
      try {
        await api(`campaigns/${id}/send/step`, "POST");
      } catch (cause) {
        setError((cause as Error).message);
      }
      try {
        await load();
      } catch (cause) {
        setError((cause as Error).message);
      }
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [id, load, review?.send]);

  useEffect(() => {
    if (
      !review?.send ||
      !["refreshing", "waiting", "scheduled", "queued"].includes(
        review.send.status,
      )
    )
      return;
    const timer = window.setInterval(
      () => void load().catch((cause) => setError(cause.message)),
      30_000,
    );
    return () => window.clearInterval(timer);
  }, [load, review?.send?.status]);

  function addIncluded(audienceId: string) {
    setIncluded((values) => [...values, audienceId]);
    setExcluded((values) => values.filter((value) => value !== audienceId));
  }

  function addExcluded(audienceId: string) {
    setExcluded((values) => [...values, audienceId]);
    setIncluded((values) => values.filter((value) => value !== audienceId));
  }

  const updateRules = useCallback((next: QueryGroup) => {
    setRules((current) =>
      JSON.stringify(current) === JSON.stringify(next) ? current : next,
    );
  }, []);
  const updateRulesValidity = useCallback((valid: boolean) => {
    setRulesValid(valid);
  }, []);

  async function readFile(file?: File) {
    if (!file) return;
    const text = await file.text();
    const merged = [...parseEmails(manual).emails, ...parseEmails(text).emails];
    setManual([...new Set(merged)].join("\n"));
  }

  async function send() {
    if (
      !review ||
      !counts?.recipients ||
      parsed.invalid.length ||
      !rulesValid ||
      (!review.serviceNotice && preferenceCategoryId === null)
    )
      return;
    if (schedule && !sendAt) {
      setError("Choose a send date and time.");
      return;
    }
    if (
      !window.confirm(
        review.serviceNotice
          ? `Send this service notice to ${counts.recipients.toLocaleString()} recipients, including ${(counts.marketingOptOutsIncluded || 0).toLocaleString()} who opted out of marketing? This must contain only essential, non-promotional information and cannot be undone.`
          : schedule
            ? `Schedule this campaign for no earlier than ${sendAt.replace("T", " ")} ${timeZone} for ${counts.recipients.toLocaleString()} recipients? It will wait for a completed Salesforce opt-out scan before sending.`
            : `Send this campaign to ${counts.recipients.toLocaleString()} recipients? This cannot be undone.`,
      )
    )
      return;
    setSending(true);
    setError("");
    try {
      await api(`campaigns/${id}/send`, "POST", {
        audienceIds: included,
        exclusionAudienceIds: excluded,
        manualExclusions: parsed.emails,
        exclusionRules: rules,
        preferenceCategoryId,
        preferenceExclusionIds,
        refreshBeforeSend,
        ...(schedule ? { sendAt } : {}),
      });
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSending(false);
    }
  }

  async function cancelSend() {
    if (
      !window.confirm(
        "Cancel this scheduled campaign? Resend may already have started sending if the send time has passed.",
      )
    )
      return;
    setSending(true);
    setError("");
    try {
      await api(`campaigns/${id}/send/cancel`, "POST");
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSending(false);
    }
  }

  if (!review)
    return (
      <section className="card campaign-recipients">
        <Loading />
      </section>
    );
  const sendState = review.send;
  const selectedSnapshots = [
    ...new Set([...included, ...excluded, ...inheritedExclusions]),
  ]
    .map((audienceId) =>
      review.audiences.find((audience) => audience.id === audienceId),
    )
    .filter((audience): audience is Audience => Boolean(audience));
  return (
    <section
      className="card campaign-recipients"
      aria-label="Audience selection"
    >
      <div className="section-toolbar">
        <div>
          <h2>Recipients</h2>
          <p>
            {review.serviceNotice
              ? "Select audiences for this service notice. Marketing opt-outs may be included; exclusions still apply."
              : "Combine audiences, choose a subscription category, and exclude anyone who should not receive this email."}
          </p>
        </div>
      </div>
      <Notice
        message={
          error ||
          (parsed.invalid.length
            ? `Check these exclusions: ${parsed.invalid.slice(0, 3).join(", ")}`
            : "")
        }
      />
      {sendState ? (
        <div
          className={`send-result ${["failed", "review", "canceled"].includes(sendState.status) ? "failed" : ""}`}
        >
          {sendState.status === "sent" ? (
            <CheckCircle2 size={22} />
          ) : ["failed", "review", "canceled"].includes(sendState.status) ? (
            <XCircle size={22} />
          ) : (
            <span className="send-pulse" />
          )}
          <div>
            <strong>
              {sendState.status === "sent"
                ? "Campaign sent"
                : sendState.status === "canceled"
                  ? "Campaign canceled"
                  : ["waiting", "scheduled"].includes(sendState.status)
                    ? "Campaign scheduled"
                    : sendState.status === "queued"
                      ? "Campaign queued at Resend"
                      : sendState.status === "refreshing"
                        ? "Checking audience freshness"
                        : sendState.status === "review"
                          ? "Send status needs review"
                          : sendState.status === "failed"
                            ? "Send stopped safely"
                            : sendState.error?.startsWith(
                                  "Waiting for consent checks:",
                                )
                              ? "Waiting for consent checks"
                              : "Preparing and sending…"}
            </strong>
            <p>
              {sendState.status === "sent"
                ? `${Number(sendState.counts.recipients || 0).toLocaleString()} addresses were submitted to Resend${sendState.finishedAt ? ` on ${date(sendState.finishedAt)}` : ""}.`
                : sendState.status === "canceled"
                  ? "The campaign was canceled. Emails already sent from a Resend queue cannot be recalled."
                  : sendState.status === "waiting"
                    ? `${Number(sendState.counts.recipients || 0).toLocaleString()} recipients · Earliest send ${date(sendState.scheduledAt)}. ${sendState.error || "Submission waits for a completed Salesforce opt-out scan and a final consent check."}`
                    : ["scheduled", "queued"].includes(sendState.status)
                      ? `${Number(sendState.counts.recipients || 0).toLocaleString()} recipients · Send time ${date(sendState.scheduledAt)}.`
                      : sendState.status === "review"
                        ? review.serviceNotice
                          ? "Resend may have accepted a transactional batch before the connection failed. Check Resend before taking any further action."
                          : "Resend may have accepted the broadcast before the connection failed. Check the Resend broadcast before taking any further action."
                        : sendState.error ||
                          (sendState.status === "refreshing"
                            ? sendState.scheduledAt
                              ? `Audience freshness will be checked around ${date(new Date(new Date(sendState.scheduledAt).getTime() - 3 * 3_600_000))}, or sooner if the send is less than 3 hours away.`
                              : "Selected audiences will be refreshed from their sources when required before recipients are frozen."
                            : review.serviceNotice
                              ? "MitoNews is sending the service notice through Resend in transactional batches."
                              : sendState.scheduledAt
                                ? `Preparing the Resend broadcast for ${date(sendState.scheduledAt)}.`
                                : "MitoNews is building the Resend segment and sending the broadcast in the background.")}
            </p>
            {sendState.status === "sent" && (
              <div style={{ marginTop: 12 }}>
                <Link
                  href={`/campaigns/${id}/results`}
                  className="button secondary"
                >
                  View campaign results <ArrowUpRight size={15} />
                </Link>
              </div>
            )}
            {sendState.scheduledAt &&
              [
                "pending",
                "refreshing",
                "importing",
                "ready",
                "waiting",
                "scheduled",
                "queued",
                "review",
              ].includes(sendState.status) && (
                <Button
                  variant="secondary"
                  busy={sending}
                  onClick={() => void cancelSend()}
                >
                  Cancel scheduled send
                </Button>
              )}
          </div>
        </div>
      ) : (
        <>
          <div className="recipient-total" role="status" aria-live="polite">
            <div>
              <small>
                {!review.serviceNotice && preferenceCategoryId === null
                  ? "Eligible emails before category"
                  : "Eligible email addresses"}
              </small>
              <strong>
                {counting ? "…" : (counts?.recipients ?? 0).toLocaleString()}
              </strong>
              <p>
                {!included.length
                  ? "Choose an audience to see the total."
                  : !review.serviceNotice && preferenceCategoryId === null
                    ? "Choose an email category to refine this total before sending."
                    : "Unique email addresses after all selected exclusions."}
              </p>
            </div>
            {counts && !counting && (
              <div className="recipient-total-details">
                <span>
                  <b>{(counts.source - counts.duplicates).toLocaleString()}</b>
                  Unique in audiences
                </span>
                <span>
                  <b>{counts.duplicates.toLocaleString()}</b>
                  Duplicate entries
                </span>
                <span>
                  <b>
                    {(
                      counts.source -
                      counts.duplicates -
                      counts.recipients
                    ).toLocaleString()}
                  </b>
                  Excluded emails
                </span>
              </div>
            )}
          </div>
          <div className="recipient-section">
            <div className="recipient-section-heading">
              <span aria-hidden="true">1</span>
              <div>
                <h3>Who should receive this email?</h3>
                <p>
                  Choose one or more saved audiences and the email category.
                </p>
              </div>
            </div>
            <div className="recipient-columns">
              <AudiencePicker
                title="Send to audiences"
                description="Audiences are combined and duplicate addresses are removed."
                audiences={review.audiences}
                selected={included}
                blocked={excluded}
                onAdd={addIncluded}
                onRemove={(audienceId) => {
                  setIncluded((values) =>
                    values.filter((value) => value !== audienceId),
                  );
                }}
              />
              <label className="recipient-category">
                Email category
                <select
                  value={preferenceCategoryId ?? "unselected"}
                  onChange={(event) => {
                    setPreferenceCategoryId(event.target.value);
                  }}
                >
                  <option value="unselected" disabled>
                    Choose a category
                  </option>
                  <option value="">No category</option>
                  {review.preferenceCategories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.title}
                    </option>
                  ))}
                </select>
                <small>
                  Contacts with no preference set are included by default.
                  Anyone who opted out of this category is excluded.
                </small>
              </label>
            </div>
          </div>
          <div className="recipient-section">
            <div className="recipient-section-heading">
              <span aria-hidden="true">2</span>
              <div>
                <h3>Who should be excluded?</h3>
                <p>
                  These rules remove matching email addresses from the send.
                </p>
              </div>
            </div>
            <div className="recipient-columns">
              <AudiencePicker
                title="Exclude audiences"
                description="Remove everyone in an audience by email address."
                optional
                audiences={review.audiences}
                selected={excluded}
                blocked={included}
                onAdd={addExcluded}
                onRemove={(audienceId) => {
                  setExcluded((values) =>
                    values.filter((value) => value !== audienceId),
                  );
                }}
              />
              <fieldset className="recipient-category-exclusions">
                <legend>Exclude people opted in to categories</legend>
                <p>Optional · remove subscribers to any selected category.</p>
                <div className="recipient-category-list">
                  {review.preferenceCategories.map((category) => (
                    <label key={category.id} className="switch-row">
                      <span>{category.title}</span>
                      <span className="toggle-switch">
                        <input
                          type="checkbox"
                          role="switch"
                          checked={preferenceExclusionIds.includes(category.id)}
                          onChange={(event) => {
                            setPreferenceExclusionIds((ids) =>
                              event.target.checked
                                ? [...ids, category.id]
                                : ids.filter((id) => id !== category.id),
                            );
                          }}
                        />
                        <span aria-hidden="true" />
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </div>
            {!!inheritedExclusions.length && (
              <p className="recipient-inherited">
                Also excluded by the selected audiences:{" "}
                {inheritedExclusions
                  .map(
                    (audienceId) =>
                      review.audiences.find(
                        (audience) => audience.id === audienceId,
                      )?.name ?? audienceId,
                  )
                  .join(", ")}
                . Matching email addresses are removed even when another Contact
                has the same address.
              </p>
            )}
          </div>
          <div className="recipient-section">
            <div className="recipient-section-heading">
              <span aria-hidden="true">3</span>
              <div>
                <h3>Fine-tune exclusions</h3>
                <p>
                  Optional rules for Contact fields or individual addresses.
                </p>
              </div>
            </div>
            {!!included.length && (
              <div className="campaign-rule-builder">
                <ContactQueryBuilder
                  initialRules={rules}
                  allowedFields={allowedFields}
                  onRulesChange={updateRules}
                  onValidityChange={updateRulesValidity}
                  title="Exclude by Contact field values"
                  description="Add conditions and groups. Anyone matching these rules is excluded. Only fields stored in every selected audience snapshot are available."
                />
              </div>
            )}
            <label className="manual-exclusions">
              Individual email exclusions{" "}
              <small>Paste addresses separated by commas or new lines.</small>
              <textarea
                rows={4}
                value={manual}
                onChange={(event) => {
                  setManual(event.target.value);
                }}
                placeholder="person@example.org"
              />
              <span className="file-button">
                <FileUp size={15} /> Add from CSV or TXT
                <input
                  type="file"
                  accept=".csv,.txt,text/csv,text/plain"
                  onChange={(event) => void readFile(event.target.files?.[0])}
                />
              </span>
            </label>
          </div>
          <div className="recipient-section">
            <div className="recipient-section-heading">
              <span aria-hidden="true">4</span>
              <div>
                <h3>Final audience review</h3>
                <p>
                  Check snapshot freshness and choose whether to refresh
                  audiences before sending.
                </p>
              </div>
            </div>
            <label className="campaign-refresh-option">
              <div>
                <strong>
                  Refresh selected audiences from source before sending
                </strong>
                <small>
                  Audiences older than {review.audienceFreshnessDays} day
                  {review.audienceFreshnessDays === 1 ? "" : "s"} refresh
                  automatically. Turn this on for time-sensitive campaigns.
                  Scheduled refreshes start up to 3 hours before the earliest
                  send.
                </small>
              </div>
              <span className="toggle-switch">
                <input
                  type="checkbox"
                  role="switch"
                  checked={refreshBeforeSend}
                  onChange={(event) =>
                    setRefreshBeforeSend(event.target.checked)
                  }
                />
                <span aria-hidden="true" />
              </span>
            </label>
            {!!selectedSnapshots.length && (
              <div className="campaign-snapshot-review">
                <p>
                  Counts above use the latest completed snapshots shown here.
                  Final recipients may change after a refresh. Scheduled sends
                  use the freshness limit at their planned send time.
                </p>
                <ul>
                  {selectedSnapshots.map((audience) => {
                    const finishedAt = audience.snapshot?.finishedAt;
                    const ageDays = finishedAt
                      ? Math.floor(
                          (Date.now() - new Date(finishedAt).getTime()) /
                            86_400_000,
                        )
                      : null;
                    const stale =
                      !finishedAt ||
                      freshnessTime - new Date(finishedAt).getTime() >
                        review.audienceFreshnessDays * 86_400_000;
                    return (
                      <li key={audience.id}>
                        <span>{audience.name}</span>
                        <small>
                          {included.includes(audience.id)
                            ? "Send audience"
                            : "Exclusion audience"}{" "}
                          ·{" "}
                          {finishedAt
                            ? `${ageDays! < 1 ? "Less than a day" : `${ageDays} day${ageDays === 1 ? "" : "s"}`} old · ${date(finishedAt)}`
                            : "No completed snapshot"}
                          {(stale || refreshBeforeSend) &&
                            " · Will refresh before sending"}
                        </small>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
          {!review.serviceNotice && schedule && (
            <div className="campaign-send-schedule">
              <label>
                Earliest send date and time ({timeZone})
                <input
                  type="datetime-local"
                  value={sendAt}
                  autoFocus
                  onChange={(event) => setSendAt(event.target.value)}
                  required
                />
              </label>
              <small>
                Scheduled sends wait for a completed Salesforce opt-out scan
                before sending.
              </small>
            </div>
          )}
          <div className="recipient-actions">
            <p>
              {counting
                ? "Updating the recipient count…"
                : counts?.recipients
                  ? `${counts.recipients.toLocaleString()} eligible email addresses${!review.serviceNotice && preferenceCategoryId === null ? " before category selection" : ""}.`
                  : "Choose an audience to enable sending."}
            </p>
            <div className="recipient-actions-buttons">
              {!review.serviceNotice && (
                <Button
                  variant="secondary"
                  disabled={sending}
                  onClick={() => setSchedule((current) => !current)}
                >
                  {schedule ? (
                    "Cancel schedule"
                  ) : (
                    <>
                      <Clock3 size={16} /> Schedule for later
                    </>
                  )}
                </Button>
              )}
              <Button
                busy={sending}
                disabled={
                  !counts?.recipients ||
                  counting ||
                  !!parsed.invalid.length ||
                  !rulesValid ||
                  (!review.serviceNotice && preferenceCategoryId === null) ||
                  (schedule && !sendAt)
                }
                onClick={() => void send()}
              >
                {schedule ? <Clock3 size={16} /> : <Send size={16} />}{" "}
                {schedule ? "Schedule campaign" : "Send campaign"}
              </Button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
