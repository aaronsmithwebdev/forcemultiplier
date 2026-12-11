"use client";
import { AudienceImport } from "./audience-import";
import { AudienceExclusions } from "./audience-exclusions";
import { FieldBrowser } from "./field-browser";
import { retryablePullError } from "@/lib/errors";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Download,
  Pause,
  X,
  RefreshCw,
  Search,
  Send,
  CalendarClock,
  Play,
  Pencil,
  Save,
} from "lucide-react";
import {
  api,
  Badge,
  Button,
  Empty,
  Heading,
  Loading,
  Notice,
  valueAt,
} from "./common";
import { useDate } from "./time-zone";
export function AudienceDetail({ id }: { id: string }) {
  const date = useDate();
  const [data, setData] = useState<any>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [progress, setProgress] = useState<any>(null),
    [offset, setOffset] = useState(0),
    [searchInput, setSearchInput] = useState(""),
    [search, setSearch] = useState(""),
    [contactsLoading, setContactsLoading] = useState(false),
    [lists, setLists] = useState<any[]>([]),
    [constantContactFields, setConstantContactFields] = useState<any[]>([]),
    [fieldMappings, setFieldMappings] = useState<Record<string, string>>({}),
    [selectedListId, setSelectedListId] = useState(""),
    [listSearch, setListSearch] = useState(""),
    [dialog, setDialog] = useState<"" | "send" | "schedule">(""),
    [cadence, setCadence] = useState("daily"),
    [intervalHours, setIntervalHours] = useState(24),
    [scheduleTime, setScheduleTime] = useState("09:00"),
    [weekday, setWeekday] = useState(1),
    [timeZone, setTimeZone] = useState("Australia/Sydney"),
    [sending, setSending] = useState(false),
    [delivery, setDelivery] = useState<any>(null),
    [message, setMessage] = useState(""),
    [editingQuery, setEditingQuery] = useState(false),
    [queryDraft, setQueryDraft] = useState(""),
    [querySaving, setQuerySaving] = useState(false),
    [manualEmail, setManualEmail] = useState(""),
    [manualBusy, setManualBusy] = useState(false);
  const [editingExclusions, setEditingExclusions] = useState(false);
  const [editingFields, setEditingFields] = useState(false);
  const [fieldsDraft, setFieldsDraft] = useState<string[]>([]);
  const [fieldsSaving, setFieldsSaving] = useState(false);
  const [exclusionDraft, setExclusionDraft] = useState<string[]>([]);
  const [exclusionSaving, setExclusionSaving] = useState(false);
  const stop = useRef(false);
  const loadVersion = useRef(0);
  const load = async () => {
    const version = ++loadVersion.current;
    setContactsLoading(true);
    try {
      const row = await api(
        `audiences/${id}?offset=${offset}&search=${encodeURIComponent(search)}`,
      );
      if (version === loadVersion.current) setData(row);
    } finally {
      if (version === loadVersion.current) setContactsLoading(false);
    }
  };
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, [id, offset, search]);
  useEffect(() => {
    const pulling = data?.runs.some(
      (run: any) =>
        run.background && ["pending", "running"].includes(run.status),
    );
    const delivering = data?.deliveries.some(
      (run: any) =>
        run.background &&
        ["pending", "running", "reconciling"].includes(run.status),
    );
    if (!pulling && !delivering) return;
    const timer = setInterval(() => void load().catch(() => {}), 5000);
    return () => clearInterval(timer);
  }, [
    id,
    data?.runs[0]?.status,
    data?.runs[0]?.processed,
    data?.deliveries[0]?.status,
    data?.deliveries[0]?.processed,
  ]);
  useEffect(() => {
    const timeout = setTimeout(() => {
      setOffset(0);
      setSearch(searchInput.trim());
    }, 300);
    return () => clearTimeout(timeout);
  }, [searchInput]);
  useEffect(() => {
    return () => {
      stop.current = true;
    };
  }, []);
  async function pull() {
    setBusy(true);
    stop.current = false;
    setError("");
    try {
      let run = await api(`audiences/${id}/pull`, "POST");
      setProgress(run);
      let failures = 0;
      let firstPage = run.background && run.status === "pending";
      while (
        !stop.current &&
        !["completed", "cancelled"].includes(run.status) &&
        !(run.background && run.status === "paused")
      ) {
        try {
          if (run.background && !firstPage) {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            run = await api(`runs/${run.id}`);
          } else run = await api(`runs/${run.id}/step`, "POST");
          firstPage = false;
          setProgress(run);
          setError(run.error || "");
          failures = 0;
        } catch (cause) {
          failures++;
          if (stop.current) break;
          if (!retryablePullError(cause, failures)) throw cause;
          if (run.background && (cause as { status?: number }).status === 409)
            firstPage = false;
          const seconds = Math.min(2 ** failures, 30);
          setError(
            `Pull interrupted. Retrying automatically in ${seconds} seconds…`,
          );
          await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
        }
      }
      await load();
    } catch (e) {
      setError((e as Error).message);
      await load().catch(() => {});
    } finally {
      setBusy(false);
    }
  }
  async function openDelivery(mode: "send" | "schedule" = "send") {
    setDialog(mode);
    const saved = mode === "schedule" ? data.schedule : null;
    if (saved) {
      setSelectedListId(saved.listId);
      setFieldMappings(
        Object.fromEntries(
          (saved.mappings || []).map((mapping: any) => [
            mapping.source,
            mapping.targetId,
          ]),
        ),
      );
      setCadence(saved.cadence);
      setIntervalHours(saved.intervalHours || 24);
      setScheduleTime(saved.localTime || "09:00");
      setWeekday(saved.weekday ?? 1);
      setTimeZone(saved.timeZone);
    } else if (mode === "schedule") {
      setSelectedListId("");
      setTimeZone(
        Intl.DateTimeFormat().resolvedOptions().timeZone || "Australia/Sydney",
      );
    }
    if (lists.length && constantContactFields.length) return;
    setSending(true);
    setError("");
    try {
      const [loaded, fieldPage] = await Promise.all([
        (async () => {
          const results: any[] = [];
          let cursor = "";
          do {
            const page = await api(
              "constant-contact/lists" +
                (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
            );
            results.push(...(page.lists || []));
            const next = page._links?.next?.href || "";
            if (next && next === cursor)
              throw new Error("List pagination did not advance.");
            cursor = next;
          } while (cursor && results.length < 5000); // ponytail: add a server-side list picker if an account reaches 5,000 lists.
          return results;
        })(),
        api("constant-contact/fields"),
      ]);
      const fields = fieldPage.custom_fields || [];
      setLists(loaded);
      setConstantContactFields(fields);
      if (!saved)
        setFieldMappings((current) => {
          if (Object.keys(current).length) return current;
          const normalize = (value: string) =>
            value
              .replace(/__c$/i, "")
              .replace(/[^a-z0-9]/gi, "")
              .toLowerCase();
          const suggested = new Set<string>();
          return Object.fromEntries(
            (mode === "send"
              ? data.completeRun?.fields || []
              : data.fields
            ).map((source: string) => {
              const sourceName = source.split(".").at(-1)!;
              const match = fields.find(
                (field: any) =>
                  !suggested.has(field.custom_field_id) &&
                  (normalize(String(field.name || "")) ===
                    normalize(sourceName) ||
                    normalize(String(field.label || "")) ===
                      normalize(sourceName)),
              );
              if (match) suggested.add(match.custom_field_id);
              return [source, match?.custom_field_id || ""];
            }),
          );
        });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }
  async function send(
    run?: any,
    listId?: string,
    mappings: { source: string; targetId: string }[] = [],
  ) {
    setSending(true);
    setError("");
    setMessage("");
    try {
      let current =
        run ||
        (await api(`audiences/${id}/deliveries`, "POST", {
          listId,
          permissionConfirmed: true,
          mappings,
        }));
      setDialog("");
      setDelivery(current);
      if (current.background) {
        if (current.status === "paused") {
          current = await api(`deliveries/${current.id}/step`, "POST");
          setDelivery(current);
        } else if (current.status === "pending")
          void api(`deliveries/${current.id}/step`, "POST").catch(() => {});
        while (
          !stop.current &&
          ["pending", "running", "reconciling"].includes(current.status)
        ) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          current = await api(`deliveries/${current.id}`);
          setDelivery(current);
        }
      } else {
        while (
          !stop.current &&
          ["pending", "running", "paused", "reconciling"].includes(
            current.status,
          )
        ) {
          current = await api(`deliveries/${current.id}/step`, "POST");
          setDelivery(current);
          if (current.activityId)
            await new Promise((resolve) => setTimeout(resolve, 1200));
        }
      }
      if (current.status === "paused")
        throw new Error(current.error || "Delivery paused. Review the error.");
      setMessage(
        current.status === "completed"
          ? `${current.submitted.toLocaleString()} contacts were sent to ${current.listName}; ${current.removed.toLocaleString()} stale memberships were removed.`
          : `Delivery finished with ${current.failed.toLocaleString()} import errors.`,
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
      await load().catch(() => {});
    } finally {
      setSending(false);
    }
  }
  async function saveSyncSchedule() {
    setSending(true);
    setError("");
    setMessage("");
    try {
      await api(`audiences/${id}/schedule`, "PUT", {
        listId: selectedListId,
        permissionConfirmed: true,
        mappings: Object.entries(fieldMappings)
          .filter(
            ([source, targetId]) => targetId && data.fields.includes(source),
          )
          .map(([source, targetId]) => ({ source, targetId })),
        cadence,
        intervalHours: cadence === "hours" ? intervalHours : null,
        localTime: cadence === "hours" ? null : scheduleTime,
        weekday: cadence === "weekly" ? weekday : null,
        timeZone,
      });
      setDialog("");
      setMessage("Scheduled sync settings were saved.");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }
  async function scheduleAction(path: string, body?: unknown) {
    setSending(true);
    setError("");
    setMessage("");
    try {
      await api(path, "POST", body);
      setMessage(
        path.endsWith("/run") ? "Scheduled sync queued." : "Schedule updated.",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  }
  async function saveQuery() {
    setQuerySaving(true);
    setError("");
    setMessage("");
    try {
      await api(`audiences/${id}`, "PUT", { query: queryDraft });
      setEditingQuery(false);
      setMessage(
        data.sourceType === "soql"
          ? "Audience query updated. The next pull will use it."
          : "Audience converted to independent SOQL. The next pull will use this query instead of the saved Salesforce source.",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setQuerySaving(false);
    }
  }
  async function saveExclusions() {
    setExclusionSaving(true);
    setError("");
    try {
      await api(`audiences/${id}/exclusions`, "PUT", {
        exclusionAudienceIds: exclusionDraft,
      });
      setEditingExclusions(false);
      setMessage(
        "Audience exclusions saved. The next list delivery will use them.",
      );
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setExclusionSaving(false);
    }
  }
  async function saveFields() {
    setFieldsSaving(true);
    setError("");
    setMessage("");
    try {
      await api(`audiences/${id}/fields`, "PUT", { fields: fieldsDraft });
      setEditingFields(false);
      setFieldMappings({});
      setMessage(
        "Fields saved. Start a new pull to populate them, then map them when sending to Constant Contact.",
      );
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setFieldsSaving(false);
    }
  }
  async function changeManualMember(email: string, method: "POST" | "DELETE") {
    setManualBusy(true);
    setError("");
    setMessage("");
    try {
      await api(`audiences/${id}/manual-members`, method, { email });
      if (method === "POST") setManualEmail("");
      setMessage(
        "Manual email list updated. Pull contacts to apply the change before sending.",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setManualBusy(false);
    }
  }
  if (!data)
    return (
      <>
        <Notice message={error} />
        <Loading />
      </>
    );
  const active = data.runs.find((r: any) =>
    ["pending", "running", "paused"].includes(r.status),
  );
  const activeDelivery = data.deliveries.find((r: any) =>
    ["pending", "running", "paused", "reconciling"].includes(r.status),
  );
  const run = busy ? progress : active;
  const sendingRun =
    data.deliveries.find((r: any) => r.id === delivery?.id) ||
    activeDelivery ||
    delivery;
  const manualChangesPending =
    data.manualVersion !== (data.completeRun?.manualVersion ?? 0);
  const schedule = data.schedule;
  const mappingFields =
    dialog === "send" ? data.completeRun?.fields || [] : data.fields;
  const weekdays = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ];
  const scheduleLabel = schedule
    ? schedule.cadence === "hours"
      ? `Every ${schedule.intervalHours} hour${schedule.intervalHours === 1 ? "" : "s"}`
      : schedule.cadence === "daily"
        ? `Daily at ${schedule.localTime}`
        : `${weekdays[schedule.weekday]} at ${schedule.localTime}`
    : "";
  const matchingLists = lists.filter((list) =>
    list.name.toLowerCase().includes(listSearch.trim().toLowerCase()),
  );
  return (
    <>
      <Link className="back-link" href="/audiences">
        <ArrowLeft size={15} />
        Audience library
      </Link>
      <Heading
        title={data.name}
        action={
          <div className="button-row">
            <Button busy={busy} disabled={busy || sending} onClick={pull}>
              <Download size={17} />
              {active
                ? "Resume pull"
                : data.sourceType === "soql"
                  ? "Pull from SOQL"
                  : "Pull contacts"}
            </Button>
            {data.completeRun && (
              <Button
                variant="secondary"
                busy={sending}
                disabled={
                  busy || sending || (manualChangesPending && !activeDelivery)
                }
                onClick={() =>
                  activeDelivery ? send(activeDelivery) : openDelivery("send")
                }
              >
                <Send size={16} />
                {activeDelivery ? "Resume delivery" : "Send to a list"}
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={busy || sending}
              onClick={() => openDelivery("schedule")}
            >
              <CalendarClock size={16} />
              {schedule ? "Edit schedule" : "Schedule sync"}
            </Button>
          </div>
        }
      />
      <Notice message={error} />
      <Notice message={message} success />
      {run && (
        <section className="card pull-progress">
          <div>
            <h3>
              {busy
                ? "Pulling your contacts…"
                : run.status === "paused"
                  ? "Pull paused"
                  : "Pull ready to resume"}
            </h3>
            <p>
              {run.processed.toLocaleString()} of{" "}
              {run.total ? run.total.toLocaleString() : "…"} records processed
            </p>
          </div>
          <div className="progress-track">
            <div
              style={{
                width: run.total
                  ? Math.min(100, (run.processed / run.total) * 100) + "%"
                  : "0%",
              }}
            />
          </div>
          <Notice message={run.error || ""} />
          <div className="button-row">
            {busy ? (
              <Button
                variant="secondary"
                onClick={() => {
                  if (run.background)
                    void api(`runs/${run.id}/pause`, "POST").catch((e) =>
                      setError(e.message),
                    );
                  else stop.current = true;
                }}
              >
                <Pause size={15} />
                Pause after this page
              </Button>
            ) : (
              <Button
                variant="ghost"
                onClick={async () => {
                  try {
                    await api(`runs/${run.id}/cancel`, "POST");
                    setProgress(null);
                    await load();
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              >
                <X size={15} />
                Cancel this pull
              </Button>
            )}
          </div>
        </section>
      )}
      {sendingRun &&
        ["pending", "running", "paused", "reconciling"].includes(
          sendingRun.status,
        ) && (
          <section className="card pull-progress">
            <div>
              <h3>
                {sendingRun.status === "reconciling"
                  ? `Reconciling ${sendingRun.listName}…`
                  : `Sending to ${sendingRun.listName}…`}
              </h3>
              <p>
                {sendingRun.processed.toLocaleString()} of{" "}
                {sendingRun.total.toLocaleString()} contacts checked ·{" "}
                {sendingRun.submitted.toLocaleString()} submitted ·{" "}
                {sendingRun.skipped.toLocaleString()} excluded ·{" "}
                {sendingRun.removed.toLocaleString()} removed
              </p>
            </div>
            <div className="progress-track">
              <div
                style={{
                  width:
                    (sendingRun.total
                      ? Math.min(
                          100,
                          (sendingRun.processed / sendingRun.total) * 100,
                        )
                      : sendingRun.status === "reconciling"
                        ? 100
                        : 0) + "%",
                }}
              />
            </div>
            <Notice message={sendingRun.error || ""} />
          </section>
        )}
      <div className="audience-meta">
        <Badge>{data.sourceType}</Badge>
        <span>
          {data.memberCount.toLocaleString()} contacts in last complete snapshot
        </span>
        <span>Updated {date(data.completeRun?.finishedAt)}</span>
      </div>
      <section className="card schedule-card">
        <div className="section-toolbar">
          <div>
            <h2>Scheduled sync</h2>
            <p>
              {schedule
                ? `${scheduleLabel} · ${schedule.timeZone} · ${schedule.listName}`
                : "Automatically pull Salesforce and deliver to Constant Contact."}
            </p>
          </div>
          <div className="button-row">
            {schedule ? (
              <>
                <Button
                  variant="ghost"
                  busy={sending}
                  disabled={sending || !schedule.enabled}
                  onClick={() => scheduleAction(`schedules/${schedule.id}/run`)}
                >
                  <Play size={15} /> Run now
                </Button>
                <Button
                  variant="secondary"
                  busy={sending}
                  onClick={() =>
                    scheduleAction(`schedules/${schedule.id}/enabled`, {
                      enabled: !schedule.enabled,
                    })
                  }
                >
                  {schedule.enabled ? "Pause" : "Resume"}
                </Button>
              </>
            ) : (
              <Button
                variant="secondary"
                onClick={() => openDelivery("schedule")}
              >
                <CalendarClock size={15} /> Set schedule
              </Button>
            )}
          </div>
        </div>
        {schedule && (
          <div className="schedule-summary">
            <span>
              <strong>Status</strong>
              <Badge tone={schedule.enabled ? "green" : "amber"}>
                {schedule.enabled
                  ? schedule.runs[0]?.status || "ready"
                  : "paused"}
              </Badge>
            </span>
            <span>
              <strong>Next run</strong>
              {schedule.enabled ? date(schedule.nextRunAt) : "Paused"}
            </span>
            <span>
              <strong>Last completed</strong>
              {date(schedule.lastCompletedAt)}
            </span>
          </div>
        )}
        {schedule?.error && <Notice message={schedule.error} />}
        {!data.schedulerReady && (
          <Notice message="Add CRON_SECRET in Vercel before saving a schedule." />
        )}
        {schedule?.runs?.length > 0 && (
          <div className="table-wrap schedule-history">
            <table>
              <thead>
                <tr>
                  <th>Scheduled</th>
                  <th>Status</th>
                  <th>Finished</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {schedule.runs.slice(0, 5).map((item: any) => (
                  <tr key={item.id}>
                    <td>{date(item.scheduledFor)}</td>
                    <td>
                      <Badge
                        tone={item.status === "completed" ? "green" : "amber"}
                      >
                        {item.status.replaceAll("_", " ")}
                      </Badge>
                    </td>
                    <td>{date(item.finishedAt)}</td>
                    <td>
                      {item.error || (item.manual ? "Run now" : "Scheduled")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <details className="card query-details">
        <summary>
          {data.sourceType === "funraisin"
            ? "Funraisin filters and personalisation fields"
            : data.sourceType === "import"
              ? "Imported list and personalisation fields"
              : "Audience SOQL and selected fields"}
        </summary>
        {editingQuery ? (
          <>
            <label>
              Audience query
              <textarea
                className="code-editor"
                value={queryDraft}
                onChange={(e) => setQueryDraft(e.target.value)}
                rows={8}
                maxLength={20000}
                spellCheck={false}
              />
            </label>
            {!["soql", "import"].includes(data.sourceType) && (
              <p className="muted">
                Saving converts this audience to independent SOQL. Future
                changes to its Salesforce {data.sourceType} will no longer
                replace the query.
              </p>
            )}
            <div className="button-row">
              <Button
                busy={querySaving}
                disabled={!queryDraft.trim() || busy || sending}
                onClick={saveQuery}
              >
                <Save size={15} /> Save query
              </Button>
              <Button
                variant="ghost"
                disabled={querySaving}
                onClick={() => {
                  setEditingQuery(false);
                  setQueryDraft(data.query);
                }}
              >
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <>
            {data.sourceType === "funraisin" ? (
              <p>
                {(() => {
                  const filters = JSON.parse(data.query);
                  const events =
                    filters.eventIds ??
                    (filters.eventId ? [filters.eventId] : []);
                  return `${filters.people === "entrants" ? (filters.paidOnly ? "Paid event entrants" : "Event entrants") : `Donors with ${filters.minDonations}${filters.maxDonations ? `–${filters.maxDonations}` : "+"} donations`} · ${events.length ? `${events.length === 1 ? "Event" : "Events"} ${events.join(", ")}` : "All events"}`;
                })()}
              </p>
            ) : (
              <pre>
                {data.sourceType === "import"
                  ? "Imported memberships are retained until removed. Pull to refresh linked Salesforce details."
                  : data.query.startsWith("report:")
                    ? `${JSON.parse(data.query.slice(7)).query}\n\nA further cross-filter from the report is applied to each pull page.`
                    : data.query}
              </pre>
            )}
            {!["funraisin", "import"].includes(data.sourceType) &&
              !data.query.startsWith("report:") && (
                <Button
                  variant="secondary"
                  disabled={busy || sending}
                  onClick={() => {
                    setQueryDraft(data.query);
                    setEditingQuery(true);
                  }}
                >
                  <Pencil size={15} /> Edit SOQL
                </Button>
              )}
          </>
        )}
        {editingFields ? (
          <>
            <FieldBrowser selected={fieldsDraft} onChange={setFieldsDraft} />
            <div className="button-row">
              <Button
                busy={fieldsSaving}
                disabled={busy || sending}
                onClick={saveFields}
              >
                <Save size={15} /> Save fields
              </Button>
              <Button
                variant="ghost"
                disabled={fieldsSaving}
                onClick={() => setEditingFields(false)}
              >
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="selected-fields">
              {data.fields.map((f: string) => (
                <Badge key={f}>{f}</Badge>
              ))}
            </div>
            {!["funraisin", "import"].includes(data.sourceType) && (
              <Button
                variant="secondary"
                disabled={busy || sending}
                onClick={() => {
                  setFieldsDraft([...data.fields]);
                  setEditingFields(true);
                }}
              >
                <Pencil size={15} /> Edit fields
              </Button>
            )}
          </>
        )}
        {!["funraisin", "import"].includes(data.sourceType) && (
          <p className="muted">
            Start a new pull after changing fields. Map new fields when sending
            to Constant Contact.
          </p>
        )}
        {data.sourceType === "funraisin" ? (
          <p className="muted">
            Each pull uses these filters against the latest completed Funraisin
            sync. Create a new audience to use different filters.
          </p>
        ) : (
          !["soql", "import"].includes(data.sourceType) && (
            <p className="muted">
              Saved criteria shown above. A new pull reads the current
              Salesforce definition and records its executed query in pull
              history.
            </p>
          )
        )}
      </details>
      <section className="card query-details">
        <h2>Excluded audiences</h2>
        {editingExclusions ? (
          <>
            <AudienceExclusions
              selected={exclusionDraft}
              onChange={setExclusionDraft}
              orgId={data.orgId}
              audienceId={id}
            />
            <div className="button-row">
              <Button
                busy={exclusionSaving}
                disabled={busy || sending}
                onClick={saveExclusions}
              >
                <Save size={15} /> Save exclusions
              </Button>
              <Button
                variant="ghost"
                disabled={exclusionSaving}
                onClick={() => setEditingExclusions(false)}
              >
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <>
            <p>
              {data.exclusionAudienceIds.length
                ? `${data.exclusionAudienceIds.length} audience${data.exclusionAudienceIds.length === 1 ? "" : "s"} excluded by email address from Constant Contact deliveries and Mailgun campaigns.`
                : "No audiences excluded from Constant Contact deliveries or Mailgun campaigns."}
            </p>
            <Button
              variant="secondary"
              disabled={busy || sending}
              onClick={() => {
                setExclusionDraft(data.exclusionAudienceIds);
                setEditingExclusions(true);
              }}
            >
              <Pencil size={15} /> Edit exclusions
            </Button>
          </>
        )}
      </section>
      <AudienceImport
        audienceId={id}
        sourceType={data.sourceType}
        onImported={() => {
          void load().catch((e) => setError(e.message));
        }}
      />
      <section className="card manual-emails-card">
        <div className="section-toolbar">
          <div>
            <h2>Manual emails</h2>
            <p>
              Add people who do not match the audience filters. A new pull
              includes them in the snapshot used for campaigns and list syncs.
            </p>
          </div>
        </div>
        <div className="manual-emails-body">
          <form
            className="manual-email-form"
            onSubmit={(event) => {
              event.preventDefault();
              void changeManualMember(manualEmail, "POST");
            }}
          >
            <label>
              Email address
              <input
                type="email"
                required
                maxLength={254}
                value={manualEmail}
                onChange={(event) => setManualEmail(event.target.value)}
                disabled={manualBusy}
              />
            </label>
            <Button type="submit" busy={manualBusy} disabled={busy || sending}>
              Add email
            </Button>
          </form>
          {manualChangesPending && (
            <p className="muted">
              Pull contacts to apply these changes before sending to a list.
            </p>
          )}
          {data.manualMembers.length > 0 && (
            <ul className="manual-email-list">
              {data.manualMembers.map((member: { email: string }) => (
                <li key={member.email}>
                  <span>{member.email}</span>
                  <Button
                    variant="ghost"
                    aria-label={`Remove ${member.email}`}
                    busy={manualBusy}
                    disabled={busy || sending}
                    onClick={() => changeManualMember(member.email, "DELETE")}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
      <section className="card">
        <div className="section-toolbar">
          <div>
            <h2>Contacts</h2>
            <p>
              {data.completeRun
                ? "Showing the last successfully completed pull."
                : "Your contacts will appear after the first complete pull."}
            </p>
          </div>
          <div className="toolbar-actions">
            <div className="search-box">
              <Search size={16} />
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                aria-label="Search pulled contacts"
                placeholder="Search names or emails…"
              />
            </div>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => load().catch((e) => setError(e.message))}
            >
              <RefreshCw size={15} />
              Refresh
            </Button>
          </div>
        </div>
        {!data.completeRun ? (
          <Empty
            title="No contacts pulled"
            description="Pull the full audience from Salesforce. This saves contacts here without adding them to Constant Contact."
          />
        ) : contactsLoading ? (
          <Loading />
        ) : (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Contact</th>
                    <th>Email</th>
                    <th>Consent</th>
                    {(data.completeRun?.fields || []).map((f: string) => (
                      <th key={f}>{f}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.members.map((m: any) => (
                    <tr key={m.personId}>
                      <td>
                        <Link
                          className="contact-link"
                          href={`/contacts/${encodeURIComponent(m.personId)}`}
                        >
                          <strong>{m.name || "Unnamed contact"}</strong>
                          <small className="block muted">
                            {m.salesforceId || "Local person"}
                          </small>
                        </Link>
                      </td>
                      <td>{m.email || "No email"}</td>
                      <td>
                        <Badge tone={m.optedOut ? "amber" : ""}>
                          {m.optedOut
                            ? "Opted out / blocked"
                            : m.salesforceId
                              ? "Not opted out in SF"
                              : "Local · consent checks apply"}
                        </Badge>
                      </td>
                      {(data.completeRun?.fields || []).map((f: string) => (
                        <td key={f}>{String(valueAt(m.data, f) ?? "—")}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="pagination">
              <span>
                {data.filteredCount === 0
                  ? "No contacts"
                  : `${offset + 1}–${Math.min(offset + 50, data.filteredCount)} of ${data.filteredCount}${search ? " matches" : ""}`}
              </span>
              <Button
                variant="ghost"
                disabled={offset === 0 || busy}
                onClick={() => setOffset(Math.max(0, offset - 50))}
              >
                Previous
              </Button>
              <Button
                variant="ghost"
                disabled={offset + 50 >= data.filteredCount || busy}
                onClick={() => setOffset(offset + 50)}
              >
                Next
              </Button>
            </div>
          </>
        )}
      </section>
      {data.deliveries.length > 0 && (
        <section className="card history-section">
          <div className="section-toolbar">
            <h2>Constant Contact deliveries</h2>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Started</th>
                  <th>List</th>
                  <th>Status</th>
                  <th>Submitted</th>
                  <th>Excluded</th>
                  <th>Removed</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {data.deliveries.map((r: any) => (
                  <tr key={r.id}>
                    <td>{date(r.createdAt)}</td>
                    <td>{r.listName}</td>
                    <td>
                      <Badge
                        tone={r.status === "completed" ? "green" : "amber"}
                      >
                        {r.status.replaceAll("_", " ")}
                      </Badge>
                    </td>
                    <td>{r.submitted.toLocaleString()}</td>
                    <td>{r.skipped.toLocaleString()}</td>
                    <td>{r.removed.toLocaleString()}</td>
                    <td>
                      {r._count?.issues ? (
                        <details className="delivery-issues">
                          <summary>
                            {r._count.issues.toLocaleString()} issues
                          </summary>
                          <div>
                            {r.issues.map((issue: any) => (
                              <p key={issue.key}>
                                <strong>{issue.reason}</strong>
                                <span>
                                  {[issue.name, issue.email]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </span>
                                {issue.detail && <small>{issue.detail}</small>}
                              </p>
                            ))}
                            {r._count.issues > r.issues.length && (
                              <small>
                                Showing the first {r.issues.length} issues.
                              </small>
                            )}
                          </div>
                        </details>
                      ) : (
                        <span className="muted">
                          {r.skipped || r.failed
                            ? "Details expired or unavailable"
                            : "—"}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <section className="card history-section">
        <div className="section-toolbar">
          <h2>Recent pulls</h2>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Started</th>
                <th>Status</th>
                <th>Records</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {data.runs.map((r: any) => (
                <tr key={r.id}>
                  <td>{date(r.createdAt)}</td>
                  <td>
                    <Badge tone={r.status === "completed" ? "green" : ""}>
                      {r.status}
                    </Badge>
                  </td>
                  <td>{r.processed}</td>
                  <td>
                    <details>
                      <summary>View query</summary>
                      <pre>{r.query}</pre>
                      {r.error && <p>{r.error}</p>}
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {dialog && (
        <div className="modal-backdrop">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="send-list-title"
            className="modal"
          >
            <div className="modal-header">
              <div>
                <h2 id="send-list-title">
                  {dialog === "schedule"
                    ? "Schedule this sync"
                    : "Send to Constant Contact"}
                </h2>
                <p>
                  {dialog === "schedule"
                    ? "Choose when this audience should be pulled and delivered."
                    : "Add eligible contacts from the last complete pull to one list."}
                </p>
              </div>
              <button
                className="icon-button"
                aria-label="Close"
                disabled={sending}
                onClick={() => setDialog("")}
              >
                <X size={20} />
              </button>
            </div>
            <Notice message={error} />
            {sending && lists.length === 0 ? (
              <Loading />
            ) : (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (dialog === "schedule") void saveSyncSchedule();
                  else
                    void send(
                      undefined,
                      selectedListId,
                      Object.entries(fieldMappings)
                        .filter(
                          ([source, targetId]) =>
                            targetId && mappingFields.includes(source),
                        )
                        .map(([source, targetId]) => ({ source, targetId })),
                    );
                }}
              >
                <label>Destination list</label>
                <div className="search-box modal-list-search">
                  <Search size={16} />
                  <input
                    value={listSearch}
                    onChange={(event) => setListSearch(event.target.value)}
                    aria-label="Search Constant Contact lists"
                    placeholder="Search Constant Contact lists…"
                    autoFocus
                  />
                </div>
                <div className="destination-list-picker">
                  {matchingLists.map((list) => (
                    <label key={list.list_id}>
                      <input
                        name="listId"
                        type="radio"
                        value={list.list_id}
                        checked={selectedListId === list.list_id}
                        onChange={() => setSelectedListId(list.list_id)}
                        required
                      />
                      <span>
                        <strong>{list.name}</strong>
                        <small>
                          {typeof list.membership_count === "number"
                            ? `${list.membership_count.toLocaleString()} members`
                            : "Constant Contact list"}
                        </small>
                      </span>
                    </label>
                  ))}
                  {matchingLists.length === 0 && (
                    <p className="empty-list-message">
                      {lists.length
                        ? "No lists match that search."
                        : "No Constant Contact lists were found."}
                    </p>
                  )}
                </div>
                {mappingFields.length > 0 && (
                  <div className="field-mapping">
                    <div>
                      <label>Custom field mapping</label>
                      <p>
                        Choose where each Salesforce value should be saved.
                        Blank values will not overwrite Constant Contact data.
                      </p>
                    </div>
                    {mappingFields.map((source: string) => {
                      const selectedElsewhere = new Set(
                        Object.entries(fieldMappings)
                          .filter(
                            ([key]) =>
                              key !== source && mappingFields.includes(key),
                          )
                          .map(([, target]) => target),
                      );
                      return (
                        <div className="mapping-row" key={source}>
                          <code>{source}</code>
                          <select
                            aria-label={`Constant Contact field for ${source}`}
                            value={fieldMappings[source] || ""}
                            onChange={(event) =>
                              setFieldMappings((current) => ({
                                ...current,
                                [source]: event.target.value,
                              }))
                            }
                          >
                            <option value="">Do not send</option>
                            {constantContactFields.map((field) => (
                              <option
                                key={field.custom_field_id}
                                value={field.custom_field_id}
                                disabled={selectedElsewhere.has(
                                  field.custom_field_id,
                                )}
                              >
                                {field.label} ({field.type})
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })}
                  </div>
                )}
                {dialog === "schedule" && (
                  <div className="schedule-fields">
                    <label>
                      Frequency
                      <select
                        value={cadence}
                        onChange={(e) => setCadence(e.target.value)}
                      >
                        <option value="daily">Daily</option>
                        <option value="weekly">Weekly</option>
                        <option value="hours">Every number of hours</option>
                      </select>
                    </label>
                    {cadence === "hours" ? (
                      <label>
                        Hours between syncs
                        <input
                          type="number"
                          min="1"
                          max="168"
                          required
                          value={intervalHours}
                          onChange={(e) =>
                            setIntervalHours(Number(e.target.value))
                          }
                        />
                      </label>
                    ) : (
                      <>
                        {cadence === "weekly" && (
                          <label>
                            Day
                            <select
                              value={weekday}
                              onChange={(e) =>
                                setWeekday(Number(e.target.value))
                              }
                            >
                              {weekdays.map((day, index) => (
                                <option key={day} value={index}>
                                  {day}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                        <label>
                          Time
                          <input
                            type="time"
                            required
                            value={scheduleTime}
                            onChange={(e) => setScheduleTime(e.target.value)}
                          />
                        </label>
                      </>
                    )}
                    <label>
                      Time zone
                      <input
                        required
                        value={timeZone}
                        onChange={(e) => setTimeZone(e.target.value)}
                      />
                    </label>
                  </div>
                )}
                <label className="consent-check">
                  <input name="permission" type="checkbox" required />
                  <span>
                    These contacts have permission to receive email. Salesforce
                    email opt-outs, missing emails, and invalid emails will be
                    excluded. Existing Constant Contact unsubscribe status will
                    be preserved. After the first delivery establishes a safe
                    baseline, contacts previously managed by this audience who
                    are no longer eligible will be removed from this list.
                    Contacts in excluded audiences will also be removed, even if
                    they were already on the list. Other list members will be
                    preserved.
                  </span>
                </label>
                <Button type="submit" busy={sending}>
                  {dialog === "schedule" ? (
                    <CalendarClock size={16} />
                  ) : (
                    <Send size={16} />
                  )}
                  {dialog === "schedule" ? "Save schedule" : "Start delivery"}
                </Button>
              </form>
            )}
          </section>
        </div>
      )}
    </>
  );
}
