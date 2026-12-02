"use client";
import Link from "next/link";
import { FUNRAISIN_FIELDS } from "@/lib/template-merge-tags";
import { useCallback, useState } from "react";
import {
  Code2,
  FileChartColumn,
  ListFilter,
  Flag,
  ArrowLeft,
  Eye,
  Save,
  Search,
  ArrowRight,
  SlidersHorizontal,
} from "lucide-react";
import { api, Badge, Button, Heading, Notice, valueAt } from "./common";
import { FieldBrowser } from "./field-browser";
import { ContactQueryBuilder } from "./query-builder";
import { AudienceExclusions } from "./audience-exclusions";
const types = [
  ["funraisin", "Funraisin", "Filter event entrants and donors.", Flag],
  ["soql", "SOQL query", "Write exactly who you need.", Code2],
  [
    "builder",
    "Query Builder",
    "Build filters without writing SOQL.",
    SlidersHorizontal,
  ],
  [
    "report",
    "Report criteria",
    "Use a saved report’s filters.",
    FileChartColumn,
  ],
  ["listview", "List view", "Use a Contact list view.", ListFilter],
  ["campaign", "Campaign", "Pull Contact members.", Flag],
] as const;
export function AudienceBuilder() {
  const [type, setType] = useState("soql"),
    [name, setName] = useState(""),
    [query, setQuery] = useState("SELECT Id FROM Contact\nWHERE Email != null"),
    [sourceId, setSourceId] = useState(""),
    [fields, setFields] = useState<string[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(""),
    [notes, setNotes] = useState<string[]>([]),
    [records, setRecords] = useState<any[] | null>(null),
    [sources, setSources] = useState<any[]>([]),
    [search, setSearch] = useState(""),
    [eventSearch, setEventSearch] = useState(""),
    [cursor, setCursor] = useState(""),
    [showFields, setShowFields] = useState(false);
  const [exclusionAudienceIds, setExclusionAudienceIds] = useState<string[]>(
    [],
  );
  const [reportPostFilter, setReportPostFilter] = useState(false);
  const updateQuery = useCallback((value: string) => {
    setQuery(value);
    setRecords(null);
  }, []);
  async function work(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  function changeType(value: string) {
    setType(value);
    setSources([]);
    setEventSearch("");
    setSourceId("");
    setNotes([]);
    setRecords(null);
    setReportPostFilter(false);
    setCursor("");
    setFields(value === "funraisin" ? [...FUNRAISIN_FIELDS] : []);
    if (value === "funraisin")
      void work("sources", async () =>
        setSources(await api("funraisin/events")),
      );
    setQuery(
      value === "funraisin"
        ? JSON.stringify({
            type: "funraisin",
            people: "entrants",
            paidOnly: false,
            minDonations: 1,
          })
        : ["soql", "builder"].includes(value)
          ? "SELECT Id FROM Contact\nWHERE Email != null"
          : "",
    );
  }
  async function loadSources(more = false) {
    await work("sources", async () => {
      const kind =
        type === "report"
          ? "reports"
          : type === "campaign"
            ? "campaigns"
            : "listviews";
      const d = await api(
        `salesforce/catalog?kind=${kind}&search=${encodeURIComponent(search)}${more && cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`,
      );
      setSources((previous) =>
        more
          ? [...previous, ...(d.records || d.listviews || [])]
          : d.records || d.listviews || [],
      );
      setCursor(d.nextRecordsUrl || "");
    });
  }
  async function selectSource(id: string) {
    setSourceId(id);
    setQuery("");
    setNotes([]);
    setRecords(null);
    setReportPostFilter(false);
    const source = sources.find((s) => (s.Id || s.id) === id);
    if (!name) setName(source?.Name || source?.label || "");
    await work("resolve", async () => {
      const data = await api("salesforce/source", "POST", { kind: type, id });
      setQuery(data.query || "");
      setNotes(data.notes || []);
      setReportPostFilter(!!data.executionQuery);
    });
  }
  const funFilters = type === "funraisin" ? JSON.parse(query) : null;
  function updateFunFilters(patch: Record<string, unknown>) {
    setQuery(JSON.stringify({ ...funFilters, ...patch }));
    if (patch.people)
      setFields(
        FUNRAISIN_FIELDS.filter(
          (field) =>
            patch.people === "entrants" || field !== "FunraisinDateOfBirth",
        ),
      );
    setRecords(null);
  }
  const queryEditor = (
    <>
      <label>
        {type === "soql" ? "Audience query" : "Generated audience query"}
        <textarea
          className="code-editor"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setRecords(null);
          }}
          readOnly={type !== "soql"}
          rows={8}
          spellCheck={false}
          placeholder="Choose a source to generate its query…"
        />
      </label>
      <small className="muted">
        Select Id from Contact. Full pulls follow every result page; preview
        displays at most 25 contacts.
      </small>
      {type !== "soql" && query && !reportPostFilter && (
        <Button
          variant="ghost"
          onClick={() => {
            setType("soql");
            setSourceId("");
            setNotes([
              "This is now an independent query. Future report or list-view edits will not change it.",
            ]);
          }}
        >
          Copy to editable SOQL
          <ArrowRight size={15} />
        </Button>
      )}
    </>
  );
  return (
    <>
      <Link className="back-link" href="/audiences">
        <ArrowLeft size={15} />
        Audience library
      </Link>
      <Heading title="New audience" />
      <Notice message={error} />
      <div className="source-types">
        {types.map(([key, label, description, Icon]) => (
          <button
            type="button"
            key={key}
            className={type === key ? "selected" : ""}
            disabled={!!busy}
            onClick={() => changeType(key)}
          >
            <Icon size={21} />
            <strong>{label}</strong>
            <small>{description}</small>
          </button>
        ))}
      </div>
      <div className="builder-grid">
        <section className="card builder-main">
          <div className="section-title">
            <span className="step-number">1</span>
            <h2>Define your audience</h2>
          </div>
          <label>
            Audience name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Active members · New South Wales"
              maxLength={120}
            />
          </label>
          {!["soql", "builder", "funraisin"].includes(type) && (
            <div className="source-picker">
              <label>
                Find a Salesforce{" "}
                {types.find((t) => t[0] === type)?.[1].toLowerCase()}
                <div className="inline-input">
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search by name"
                  />
                  <Button
                    variant="secondary"
                    busy={busy === "sources"}
                    disabled={!!busy}
                    onClick={() => loadSources()}
                  >
                    <Search size={16} />
                    Browse
                  </Button>
                </div>
              </label>
              {sources.length > 0 && (
                <label>
                  Source
                  <select
                    value={sourceId}
                    onChange={(e) => selectSource(e.target.value)}
                    disabled={!!busy}
                  >
                    <option value="">Choose a source…</option>
                    {sources.map((s) => (
                      <option key={s.Id || s.id} value={s.Id || s.id}>
                        {s.Name || s.label || s.developerName}
                        {s.FolderName ? " · " + s.FolderName : ""}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {cursor && (
                <Button
                  variant="ghost"
                  disabled={!!busy}
                  onClick={() => loadSources(true)}
                >
                  Load more sources
                </Button>
              )}
            </div>
          )}
          {notes.length > 0 && (
            <div className={`notice ${query ? "success" : "error"}`}>
              <div>
                {notes.map((n, i) => (
                  <p key={i}>{n}</p>
                ))}
                {!query && (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setType("soql");
                      setSourceId("");
                      setQuery("SELECT Id FROM Contact\nWHERE Email != null");
                      setNotes([]);
                    }}
                  >
                    Use an independent SOQL query
                  </Button>
                )}
              </div>
            </div>
          )}
          {funFilters && (
            <div className="source-picker">
              <label>
                People
                <select
                  value={funFilters.people}
                  onChange={(e) => updateFunFilters({ people: e.target.value })}
                >
                  <option value="entrants">Event entrants</option>
                  <option value="donors">Donors</option>
                </select>
              </label>
              <div>
                <label htmlFor="funraisin-event-search">Events</label>
                <input
                  id="funraisin-event-search"
                  value={eventSearch}
                  onChange={(e) => setEventSearch(e.target.value)}
                  placeholder="Search events"
                />
                <p className="muted">
                  {funFilters.eventIds?.length
                    ? `${funFilters.eventIds.length} events selected. Uncheck them all to include every event.`
                    : "All events included. Tick the events you want to limit this audience to."}
                </p>
                <div className="destination-list-picker">
                  {sources
                    .filter((event) =>
                      event.name
                        .toLowerCase()
                        .includes(eventSearch.toLowerCase()),
                    )
                    .map((event) => (
                      <label key={event.id}>
                        <input
                          type="checkbox"
                          checked={
                            funFilters.eventIds?.includes(event.id) ?? false
                          }
                          onChange={(e) => {
                            const selected: string[] =
                              funFilters.eventIds ?? [];
                            const eventIds = e.target.checked
                              ? [...selected, event.id]
                              : selected.filter((id) => id !== event.id);
                            updateFunFilters({
                              eventIds: eventIds.length ? eventIds : undefined,
                            });
                          }}
                        />
                        {event.name}
                      </label>
                    ))}
                </div>
              </div>
              {funFilters.people === "entrants" ? (
                <label className="consent-check">
                  <input
                    type="checkbox"
                    checked={funFilters.paidOnly}
                    onChange={(e) =>
                      updateFunFilters({ paidOnly: e.target.checked })
                    }
                  />
                  Paid entrants only
                </label>
              ) : (
                <>
                  <label>
                    Minimum donations
                    <input
                      type="number"
                      min="1"
                      max="150000"
                      value={funFilters.minDonations}
                      onChange={(e) =>
                        updateFunFilters({
                          minDonations: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label>
                    Maximum donations (optional)
                    <input
                      type="number"
                      min="1"
                      max="150000"
                      value={funFilters.maxDonations ?? ""}
                      onChange={(e) =>
                        updateFunFilters({
                          maxDonations: e.target.value
                            ? Number(e.target.value)
                            : undefined,
                        })
                      }
                    />
                  </label>
                </>
              )}
              <p className="muted">
                Paid entrants are selected using the registration’s is_paid flag
                only. Donation counts include paid donations with a positive
                amount after refunds, within the selected events or across all
                events. Only contacts linked to Salesforce are included.
              </p>
            </div>
          )}
          {type === "builder" && <ContactQueryBuilder onChange={updateQuery} />}
          {type === "funraisin" ? null : type === "builder" ? (
            <details className="builder-query-details">
              <summary>
                <Code2 size={15} /> View generated SOQL
              </summary>
              {queryEditor}
            </details>
          ) : (
            queryEditor
          )}
          <div className="section-title second">
            <span className="step-number">2</span>
            <h2>
              {type === "funraisin"
                ? "Personalisation fields"
                : "Choose additional fields"}
            </h2>
          </div>
          <p className="muted">
            Names, email addresses and opt-outs are included automatically.
          </p>
          {type !== "funraisin" && (
            <Button
              variant="secondary"
              disabled={!!busy}
              onClick={() => setShowFields(!showFields)}
            >
              {showFields
                ? "Close field explorer"
                : "Explore related objects & custom fields"}
              <ArrowRight size={16} />
            </Button>
          )}
          {type !== "funraisin" && showFields && (
            <FieldBrowser selected={fields} onChange={setFields} />
          )}{" "}
          {(type === "funraisin" || !showFields) && fields.length > 0 && (
            <div className="selected-fields">
              {fields.map((f) => (
                <Badge key={f}>{f}</Badge>
              ))}
            </div>
          )}
          <div className="section-title second">
            <span className="step-number">3</span>
            <h2>Exclude other audiences</h2>
          </div>
          <AudienceExclusions
            selected={exclusionAudienceIds}
            onChange={setExclusionAudienceIds}
          />
          <div className="builder-actions">
            <Button
              variant="secondary"
              busy={busy === "preview"}
              disabled={!query || !!busy}
              onClick={() =>
                work("preview", async () => {
                  const data = await api(
                    type === "funraisin"
                      ? "funraisin/preview"
                      : type === "report"
                        ? "salesforce/report-preview"
                        : "salesforce/preview",
                    "POST",
                    {
                      query,
                      fields,
                      ...(type === "report" ? { sourceId } : {}),
                    },
                  );
                  setRecords(data.records);
                })
              }
            >
              <Eye size={17} />
              Preview contacts
            </Button>
            <Button
              busy={busy === "save"}
              disabled={!name.trim() || !query || !!busy}
              onClick={() =>
                work("save", async () => {
                  const row = await api("audiences", "POST", {
                    name,
                    sourceType: type === "builder" ? "soql" : type,
                    sourceId: sourceId || undefined,
                    query,
                    fields,
                    exclusionAudienceIds,
                  });
                  window.location.assign("/audiences/" + row.id);
                })
              }
            >
              <Save size={17} />
              Save audience
            </Button>
          </div>
        </section>
        <aside className="builder-aside">
          <div className="card">
            <h3>How audience pulls work</h3>
            <ol className="how-list">
              <li>
                <strong>Choose who belongs</strong>
                <p>
                  Use Salesforce criteria or Funraisin event and donation
                  filters.
                </p>
              </li>
              <li>
                <strong>Bring the useful details</strong>
                <p>Pick custom fields and follow parent relationships.</p>
              </li>
              <li>
                <strong>Pull a complete snapshot</strong>
                <p>
                  Save, then pull your audience. You can pause and resume page
                  by page.
                </p>
              </li>
            </ol>
          </div>
          <div className="aside-note">
            {type === "funraisin"
              ? "Funraisin audiences use the latest completed sync. Event and donation fields are included automatically and can be inserted into email content. For entrants across all events, the username and fundraising URL use the most recent matching event. If you include multiple event audiences, personalisation uses the first matching Funraisin snapshot."
              : "Report and list-view sources follow their saved Salesforce definitions on each new pull. Unsupported report rules are flagged for review."}
          </div>
        </aside>
      </div>
      {records && (
        <section className="card preview-section">
          <div className="section-toolbar">
            <div>
              <h2>Contact preview</h2>
              <p>
                A sample of up to 25 contacts. No provider data has been
                changed.
              </p>
            </div>
            <Badge>{records.length} shown</Badge>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {["Name", "Email", "Email opt-out", ...fields].map((f) => (
                    <th key={f}>{f}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {records.map((r) => (
                  <tr key={r.Id}>
                    <td>
                      {[r.FirstName, r.LastName].filter(Boolean).join(" ") ||
                        r.Id}
                    </td>
                    <td>{r.Email || "—"}</td>
                    <td>{r.HasOptedOutOfEmail ? "Opted out" : "No"}</td>
                    {fields.map((f) => (
                      <td key={f}>{String(valueAt(r, f) ?? "—")}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {records.length === 0 && (
              <div className="empty">
                <p>No matching contacts.</p>
              </div>
            )}
          </div>
        </section>
      )}
    </>
  );
}
