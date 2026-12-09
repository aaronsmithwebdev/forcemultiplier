"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Play, RefreshCw, Trash2 } from "lucide-react";
import { api, Badge, Button, Loading, Notice } from "./common";
import { useDate } from "./time-zone";

type CategoryItem = {
  id: string;
  title: string;
  description: string;
};

type Mapping = {
  id: string;
  categoryId: string;
  objectName: string;
  contactField: string | null;
  contactRelationship: string | null;
  matchField: string | null;
  matchValue: string | null;
  fieldName: string;
  fieldType: string;
  optedInValue: string;
  optedOutValue: string;
  version: number;
  lastScannedAt: string | null;
  scanning: boolean;
};

type SyncEvent = {
  id: string;
  categoryId: string;
  email: string | null;
  optedIn: boolean;
  direction: string;
  source: string;
  sourceUpdatedAt: string;
  salesforceContactId: string | null;
  salesforceRecordId: string | null;
  status: string;
  attempts: number;
  error: string | null;
  recordedAt: string;
  processedAt: string | null;
};

type SyncState = {
  connected: boolean;
  orgId: string | null;
  orgLabel: string | null;
  schedulerReady: boolean;
  sync: {
    enabled: boolean;
    orgId: string | null;
    scanning: boolean;
    lastRunAt: string | null;
    lastCompletedAt: string | null;
    error: string | null;
    counts: Record<string, number>;
  };
  mappings: Mapping[];
  recentEvents: SyncEvent[];
};

type ObjectOption = {
  name: string;
  label: string;
  custom: boolean;
  contactFields: { field: string; relationshipName: string | null }[];
};

type FieldOption = {
  name: string;
  label: string;
  type: string;
  restrictedPicklist: boolean;
  picklistValues: { label: string; value: string }[];
};

type ObjectFields = {
  name: string;
  label: string;
  isContact: boolean;
  contactFields: {
    name: string;
    label: string;
    relationshipName: string;
    nillable: boolean;
  }[];
  targetFields: FieldOption[];
  matchFields: FieldOption[];
};

const statusLabel: Record<string, string> = {
  queued: "Queued",
  pending: "Pending write",
  written: "Updated",
  created: "Created",
  already_synced: "Already matched",
  recorded: "Imported",
  unmatched: "No Contact match",
  ambiguous: "Multiple matches",
  invalid_email: "Invalid email",
  superseded: "Superseded",
  failed: "Failed",
};

const statusTone = (status: string) =>
  ["written", "created", "already_synced", "recorded"].includes(status)
    ? "green"
    : ["failed", "ambiguous", "unmatched", "invalid_email"].includes(status)
      ? "amber"
      : "";

function mappingSummary(mapping: Mapping) {
  const target = `${mapping.objectName}.${mapping.fieldName}`;
  const filter =
    mapping.objectName !== "Contact"
      ? [
          mapping.contactField ? `via ${mapping.contactField}` : "",
          mapping.matchField && mapping.matchValue
            ? `${mapping.matchField} = “${mapping.matchValue}”`
            : "1 record per Contact",
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
  return {
    target,
    filter,
    values: `In: ${mapping.optedInValue} · Out: ${mapping.optedOutValue}`,
  };
}

export function PreferenceSalesforceSync({
  categories,
  onSyncComplete,
}: {
  categories: CategoryItem[];
  onSyncComplete: () => Promise<void>;
}) {
  const date = useDate();
  const [state, setState] = useState<SyncState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  // Mapping dialog state
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [activeCategory, setActiveCategory] = useState<CategoryItem | null>(
    null,
  );
  const [objects, setObjects] = useState<ObjectOption[] | null>(null);
  const [loadingObjects, setLoadingObjects] = useState(false);
  const [objectFields, setObjectFields] = useState<ObjectFields | null>(null);
  const [loadingFields, setLoadingFields] = useState(false);
  const [dialogError, setDialogError] = useState("");

  const [objectName, setObjectName] = useState("Contact");
  const [contactField, setContactField] = useState("");
  const [matchField, setMatchField] = useState("");
  const [matchValue, setMatchValue] = useState("");
  const [fieldName, setFieldName] = useState("");
  const [optedInValue, setOptedInValue] = useState("true");
  const [optedOutValue, setOptedOutValue] = useState("false");

  const loadState = useCallback(async () => {
    try {
      const data = await api("preferences/salesforce");
      setState(data);
      setError("");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const loadObjects = useCallback(async () => {
    setLoadingObjects(true);
    setDialogError("");
    try {
      const data = await api("preferences/salesforce/objects");
      setObjects(data.objects);
    } catch (cause) {
      setDialogError((cause as Error).message);
    } finally {
      setLoadingObjects(false);
    }
  }, []);

  const loadFields = useCallback(
    async (
      targetObject: string,
      preset?: {
        contactField?: string | null;
        matchField?: string | null;
        matchValue?: string | null;
        fieldName?: string;
        optedInValue?: string;
        optedOutValue?: string;
      },
    ) => {
      setLoadingFields(true);
      setObjectFields(null);
      setDialogError("");
      try {
        const data: ObjectFields = await api(
          `preferences/salesforce/fields?object=${encodeURIComponent(targetObject)}`,
        );
        setObjectFields(data);
        if (data.isContact) {
          setContactField("");
          setMatchField("");
          setMatchValue("");
        } else {
          const validContact =
            preset?.contactField &&
            data.contactFields.some((f) => f.name === preset.contactField)
              ? preset.contactField
              : data.contactFields.length === 1
                ? data.contactFields[0].name
                : "";
          setContactField(validContact);
          const validMatch =
            preset?.matchField &&
            data.matchFields.some((f) => f.name === preset.matchField)
              ? preset.matchField
              : "";
          setMatchField(validMatch);
          setMatchValue(validMatch ? (preset?.matchValue ?? "") : "");
        }
        const validTarget =
          preset?.fieldName &&
          data.targetFields.some((f) => f.name === preset.fieldName)
            ? preset.fieldName
            : "";
        setFieldName(validTarget);
        if (validTarget && preset?.optedInValue && preset?.optedOutValue) {
          setOptedInValue(preset.optedInValue);
          setOptedOutValue(preset.optedOutValue);
        } else {
          setOptedInValue("");
          setOptedOutValue("");
        }
      } catch (cause) {
        setDialogError((cause as Error).message);
      } finally {
        setLoadingFields(false);
      }
    },
    [],
  );

  function openMappingDialog(category: CategoryItem) {
    const existing = state?.mappings.find((m) => m.categoryId === category.id);
    setActiveCategory(category);
    setDialogError("");
    const initialObject = existing?.objectName || "Contact";
    setObjectName(initialObject);
    setContactField(existing?.contactField ?? "");
    setMatchField(existing?.matchField ?? "");
    setMatchValue(existing?.matchValue ?? "");
    setFieldName(existing?.fieldName ?? "");
    setOptedInValue(existing?.optedInValue ?? "");
    setOptedOutValue(existing?.optedOutValue ?? "");
    dialogRef.current?.showModal();
    if (!objects) void loadObjects();
    void loadFields(
      initialObject,
      existing
        ? {
            contactField: existing.contactField,
            matchField: existing.matchField,
            matchValue: existing.matchValue,
            fieldName: existing.fieldName,
            optedInValue: existing.optedInValue,
            optedOutValue: existing.optedOutValue,
          }
        : undefined,
    );
  }

  function handleFieldChange(nextFieldName: string) {
    setFieldName(nextFieldName);
    const meta = objectFields?.targetFields.find(
      (f) => f.name === nextFieldName,
    );
    if (!meta) {
      setOptedInValue("");
      setOptedOutValue("");
      return;
    }
    if (meta.type === "boolean") {
      setOptedInValue("true");
      setOptedOutValue("false");
    } else if (meta.type === "picklist" && meta.picklistValues.length) {
      const optInGuess =
        meta.picklistValues.find((v) =>
          /\b(opt(?:ed)?[\s_-]*in|subscrib|yes|true|active)\b/i.test(
            `${v.value} ${v.label}`,
          ),
        )?.value ??
        meta.picklistValues[0]?.value ??
        "";
      const optOutGuess =
        meta.picklistValues.find(
          (v) =>
            v.value !== optInGuess &&
            /\b(opt(?:ed)?[\s_-]*out|unsubscrib|no|false|inactive)\b/i.test(
              `${v.value} ${v.label}`,
            ),
        )?.value ??
        meta.picklistValues.find((v) => v.value !== optInGuess)?.value ??
        "";
      setOptedInValue(optInGuess);
      setOptedOutValue(optOutGuess);
    } else {
      setOptedInValue("Opted In");
      setOptedOutValue("Opted Out");
    }
  }

  async function saveMapping(event: React.FormEvent) {
    event.preventDefault();
    if (!activeCategory) return;
    setBusy("save-mapping");
    setDialogError("");
    setMessage("");
    try {
      await api(`preferences/salesforce/mappings/${activeCategory.id}`, "PUT", {
        objectName,
        contactField: objectName === "Contact" ? null : contactField || null,
        matchField: objectName === "Contact" ? null : matchField || null,
        matchValue:
          objectName === "Contact" || !matchField ? null : matchValue.trim(),
        fieldName,
        optedInValue: optedInValue.trim(),
        optedOutValue: optedOutValue.trim(),
      });
      dialogRef.current?.close();
      await loadState();
      setMessage(`Saved Salesforce mapping for “${activeCategory.title}”.`);
    } catch (cause) {
      setDialogError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function removeMapping() {
    if (
      !activeCategory ||
      !window.confirm(
        `Remove the Salesforce mapping for “${activeCategory.title}”? Existing local preferences will remain.`,
      )
    )
      return;
    setBusy("delete-mapping");
    setDialogError("");
    setMessage("");
    try {
      await api(
        `preferences/salesforce/mappings/${activeCategory.id}`,
        "DELETE",
      );
      dialogRef.current?.close();
      await loadState();
      setMessage(`Removed Salesforce mapping for “${activeCategory.title}”.`);
    } catch (cause) {
      setDialogError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function syncAction(
    name: string,
    request: () => Promise<any>,
    success: string | ((result: any) => string),
  ) {
    setBusy(name);
    setError("");
    setMessage("");
    try {
      const result = await request();
      await loadState();
      if (name === "run") await onSyncComplete();
      setMessage(typeof success === "function" ? success(result) : success);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }

  const mappingsByCategory = new Map(
    (state?.mappings ?? []).map((m) => [m.categoryId, m]),
  );
  const categoryTitle = (id: string) =>
    categories.find((c) => c.id === id)?.title ?? "Category";
  const selectedFieldMeta = objectFields?.targetFields.find(
    (f) => f.name === fieldName,
  );
  const selectedMatchMeta = objectFields?.matchFields.find(
    (f) => f.name === matchField,
  );
  const existingForActive = activeCategory
    ? mappingsByCategory.get(activeCategory.id)
    : null;

  const counts = state?.sync.counts ?? {};
  const inboundCount = counts["salesforce_to_forcemultiplier:recorded"] || 0;
  const outboundCount =
    (counts["forcemultiplier_to_salesforce:written"] || 0) +
    (counts["forcemultiplier_to_salesforce:created"] || 0) +
    (counts["forcemultiplier_to_salesforce:already_synced"] || 0);
  const unresolvedCount = ["failed", "unmatched", "ambiguous"].reduce(
    (total, status) =>
      total + (counts[`forcemultiplier_to_salesforce:${status}`] || 0),
    0,
  );

  return (
    <section className="card preference-card preference-salesforce">
      <div className="writeback-title">
        <span>
          <ArrowLeftRight size={17} />
          <strong>Salesforce two-way preference sync</strong>
        </span>
        <Badge
          tone={!state?.connected ? "" : state.sync.enabled ? "green" : ""}
        >
          {!state?.connected
            ? "Not connected"
            : state.sync.enabled
              ? "Active"
              : "Off"}
        </Badge>
      </div>
      <p>
        Map each email preference category to a field on <code>Contact</code> or
        a related Salesforce object (such as a custom <code>Preference__c</code>{" "}
        object). Changes in MitoNews write back to Salesforce, and updates made
        by staff in Salesforce sync back here automatically every five minutes.
      </p>
      <Notice message={error} />
      <Notice message={message} success />
      {state && !state.schedulerReady && (
        <Notice message="Scheduled Salesforce preference sync needs CRON_SECRET configured in the hosting environment." />
      )}
      {state?.sync.error && <Notice message={state.sync.error} />}

      {loading ? (
        <Loading />
      ) : !state?.connected ? (
        <p className="preference-empty">
          Connect Salesforce in <strong>Connections</strong> to map preference
          categories and enable two-way sync.
        </p>
      ) : (
        <>
          <div className="preference-sync-controls">
            {state.sync.enabled ? (
              <>
                <small>
                  Connected org: {state.orgLabel || state.orgId} · Last checked{" "}
                  {date(state.sync.lastRunAt)} · Last complete scan{" "}
                  {date(state.sync.lastCompletedAt)}
                  {state.sync.scanning ? " · Scan in progress" : ""}
                </small>
                <div className="writeback-counts">
                  <span>
                    <strong>{inboundCount.toLocaleString()}</strong>
                    from Salesforce
                  </span>
                  <span>
                    <strong>{outboundCount.toLocaleString()}</strong>
                    synced to Salesforce
                  </span>
                  <span>
                    <strong>{unresolvedCount.toLocaleString()}</strong>
                    needs review
                  </span>
                </div>
                <div className="button-row">
                  <Button
                    type="button"
                    variant="secondary"
                    busy={busy === "run"}
                    disabled={!!busy}
                    onClick={() =>
                      syncAction(
                        "run",
                        () => api("preferences/salesforce/sync/run", "POST"),
                        "Salesforce preference sync completed.",
                      )
                    }
                  >
                    <Play size={15} /> Run now
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    busy={busy === "retry"}
                    disabled={!!busy || !unresolvedCount}
                    onClick={() =>
                      syncAction(
                        "retry",
                        () => api("preferences/salesforce/sync/retry", "POST"),
                        (result) =>
                          `${result.retried} unresolved preference update${result.retried === 1 ? "" : "s"} queued to retry.`,
                      )
                    }
                  >
                    Retry unresolved
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={!!busy}
                    onClick={() =>
                      syncAction(
                        "disable",
                        () =>
                          api("preferences/salesforce/sync", "PUT", {
                            enabled: false,
                          }),
                        "Salesforce preference sync turned off. Saved mappings are kept.",
                      )
                    }
                  >
                    Turn off
                  </Button>
                </div>
              </>
            ) : (
              <div className="button-row">
                <Button
                  type="button"
                  variant="secondary"
                  busy={busy === "enable"}
                  disabled={!!busy || !state.mappings.length}
                  onClick={() =>
                    syncAction(
                      "enable",
                      () =>
                        api("preferences/salesforce/sync", "PUT", {
                          enabled: true,
                        }),
                      "Salesforce preference sync enabled. Select Run now to start immediately, or wait for the 5-minute schedule.",
                    )
                  }
                >
                  Enable two-way sync
                </Button>
                {!state.mappings.length && (
                  <small>Map at least one category below to enable sync.</small>
                )}
              </div>
            )}
          </div>

          <div className="preference-mappings-section">
            <div className="preference-card-heading">
              <h3>Category field mappings</h3>
              <span>
                {state.mappings.length} / {categories.length} mapped
              </span>
            </div>
            {categories.length ? (
              <ul className="preference-mapping-list">
                {categories.map((category) => {
                  const mapping = mappingsByCategory.get(category.id);
                  const summary = mapping ? mappingSummary(mapping) : null;
                  return (
                    <li key={category.id}>
                      <div className="preference-mapping-info">
                        <strong>{category.title}</strong>
                        {summary ? (
                          <div className="preference-mapping-meta">
                            <code>{summary.target}</code>
                            {summary.filter && <span>{summary.filter}</span>}
                            <span>{summary.values}</span>
                          </div>
                        ) : (
                          <p>Not mapped to Salesforce</p>
                        )}
                      </div>
                      <button
                        type="button"
                        className="button secondary"
                        disabled={!!busy}
                        onClick={() => openMappingDialog(category)}
                      >
                        {mapping ? "Edit mapping" : "Map to Salesforce"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="preference-empty">
                Add a preference category above before mapping fields to
                Salesforce.
              </p>
            )}
          </div>

          {state.recentEvents.length > 0 && (
            <div className="preference-sync-log">
              <div className="preference-card-heading">
                <h3>Recent Salesforce sync activity</h3>
              </div>
              <ul className="preference-sync-event-list">
                {state.recentEvents.slice(0, 15).map((event) => (
                  <li key={event.id}>
                    <span>
                      <strong>{event.email || "Missing email"}</strong>
                      <small>
                        {categoryTitle(event.categoryId)} ·{" "}
                        {event.optedIn ? "Opted in" : "Opted out"}
                      </small>
                    </span>
                    <span className="preference-sync-direction">
                      {event.direction === "salesforce_to_forcemultiplier"
                        ? "Salesforce → MitoNews"
                        : "MitoNews → Salesforce"}
                    </span>
                    <span>
                      <Badge tone={statusTone(event.status)}>
                        {statusLabel[event.status] || event.status}
                      </Badge>
                      {event.error && <small>{event.error}</small>}
                    </span>
                    <time dateTime={event.recordedAt}>
                      {date(event.recordedAt)}
                    </time>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      <dialog
        className="modal preference-mapping-dialog"
        ref={dialogRef}
        aria-labelledby="sf-mapping-title"
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClose={() => {
          setActiveCategory(null);
          setDialogError("");
        }}
      >
        <div className="modal-header">
          <h2 id="sf-mapping-title">
            Map “{activeCategory?.title}” to Salesforce
          </h2>
          <button
            type="button"
            className="button secondary"
            disabled={!!busy}
            onClick={() => dialogRef.current?.close()}
          >
            Close
          </button>
        </div>
        <Notice message={dialogError} />
        <form className="preference-mapping-form" onSubmit={saveMapping}>
          <div className="preference-mapping-row">
            <label>
              Salesforce object
              <select
                required
                disabled={!!busy || loadingObjects}
                value={objectName}
                onChange={(event) => {
                  const next = event.target.value;
                  setObjectName(next);
                  void loadFields(next);
                }}
              >
                {objects ? (
                  <>
                    <option value="Contact">Contact (standard object)</option>
                    {objects
                      .filter((obj) => obj.name !== "Contact")
                      .map((obj) => (
                        <option key={obj.name} value={obj.name}>
                          {obj.label} ({obj.name})
                          {obj.custom ? " — custom" : ""}
                        </option>
                      ))}
                  </>
                ) : (
                  <option value={objectName}>{objectName}</option>
                )}
              </select>
            </label>
            <button
              type="button"
              className="button ghost"
              title="Refresh Salesforce objects and fields"
              disabled={!!busy || loadingObjects || loadingFields}
              onClick={() => {
                void loadObjects();
                void loadFields(objectName, {
                  contactField,
                  matchField,
                  matchValue,
                  fieldName,
                  optedInValue,
                  optedOutValue,
                });
              }}
            >
              <RefreshCw size={15} /> Refresh
            </button>
          </div>

          {loadingFields ? (
            <Loading />
          ) : (
            objectFields && (
              <>
                {!objectFields.isContact && (
                  <>
                    <label>
                      Contact link field on {objectFields.label}
                      <select
                        required
                        disabled={!!busy}
                        value={contactField}
                        onChange={(event) =>
                          setContactField(event.target.value)
                        }
                      >
                        <option value="">Choose Contact lookup field</option>
                        {objectFields.contactFields.map((field) => (
                          <option key={field.name} value={field.name}>
                            {field.label} ({field.name})
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="preference-mapping-grid">
                      <label>
                        Match record by field (optional)
                        <select
                          disabled={!!busy}
                          value={matchField}
                          onChange={(event) => {
                            const next = event.target.value;
                            setMatchField(next);
                            if (!next) setMatchValue("");
                            else if (!matchValue && activeCategory)
                              setMatchValue(activeCategory.title);
                          }}
                        >
                          <option value="">
                            None — one record per Contact
                          </option>
                          {objectFields.matchFields.map((field) => (
                            <option key={field.name} value={field.name}>
                              {field.label} ({field.name})
                            </option>
                          ))}
                        </select>
                      </label>

                      {matchField && (
                        <label>
                          Match value
                          {selectedMatchMeta?.type === "picklist" &&
                          selectedMatchMeta.restrictedPicklist &&
                          selectedMatchMeta.picklistValues.length ? (
                            <select
                              required
                              disabled={!!busy}
                              value={matchValue}
                              onChange={(event) =>
                                setMatchValue(event.target.value)
                              }
                            >
                              <option value="">Choose a value</option>
                              {selectedMatchMeta.picklistValues.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                  {opt.label !== opt.value
                                    ? ` (${opt.value})`
                                    : ""}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <>
                              <input
                                required
                                maxLength={255}
                                list="sf-match-picklist-values"
                                disabled={!!busy}
                                value={matchValue}
                                placeholder={
                                  activeCategory?.title || "Category name"
                                }
                                onChange={(event) =>
                                  setMatchValue(event.target.value)
                                }
                              />
                              {selectedMatchMeta?.picklistValues.length ? (
                                <datalist id="sf-match-picklist-values">
                                  {selectedMatchMeta.picklistValues.map(
                                    (opt) => (
                                      <option
                                        key={opt.value}
                                        value={opt.value}
                                      />
                                    ),
                                  )}
                                </datalist>
                              ) : null}
                            </>
                          )}
                        </label>
                      )}
                    </div>
                    <small className="preference-mapping-hint">
                      Leave record matching blank if each Contact has a single{" "}
                      <code>{objectFields.name}</code> record with separate
                      fields per preference. Choose a match field (for example{" "}
                      <code>Category__c</code>) if each preference is its own
                      row linked to the Contact.
                    </small>
                  </>
                )}

                <label>
                  Field to update
                  <select
                    required
                    disabled={!!busy}
                    value={fieldName}
                    onChange={(event) => handleFieldChange(event.target.value)}
                  >
                    <option value="">Choose a field</option>
                    {objectFields.targetFields.map((field) => (
                      <option key={field.name} value={field.name}>
                        {field.label} ({field.name} · {field.type})
                      </option>
                    ))}
                  </select>
                </label>

                {selectedFieldMeta && (
                  <div className="preference-mapping-grid">
                    {selectedFieldMeta.type === "boolean" ? (
                      <>
                        <label>
                          Value when opted in
                          <select
                            required
                            disabled={!!busy}
                            value={optedInValue}
                            onChange={(event) => {
                              const next = event.target.value;
                              setOptedInValue(next);
                              setOptedOutValue(
                                next === "true" ? "false" : "true",
                              );
                            }}
                          >
                            <option value="true">true (checked)</option>
                            <option value="false">false (unchecked)</option>
                          </select>
                        </label>
                        <label>
                          Value when opted out
                          <select
                            required
                            disabled={!!busy}
                            value={optedOutValue}
                            onChange={(event) => {
                              const next = event.target.value;
                              setOptedOutValue(next);
                              setOptedInValue(
                                next === "true" ? "false" : "true",
                              );
                            }}
                          >
                            <option value="false">false (unchecked)</option>
                            <option value="true">true (checked)</option>
                          </select>
                        </label>
                      </>
                    ) : selectedFieldMeta.type === "picklist" &&
                      selectedFieldMeta.restrictedPicklist &&
                      selectedFieldMeta.picklistValues.length ? (
                      <>
                        <label>
                          Value when opted in
                          <select
                            required
                            disabled={!!busy}
                            value={optedInValue}
                            onChange={(event) =>
                              setOptedInValue(event.target.value)
                            }
                          >
                            <option value="">Choose a value</option>
                            {selectedFieldMeta.picklistValues.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                                {opt.label !== opt.value
                                  ? ` (${opt.value})`
                                  : ""}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Value when opted out
                          <select
                            required
                            disabled={!!busy}
                            value={optedOutValue}
                            onChange={(event) =>
                              setOptedOutValue(event.target.value)
                            }
                          >
                            <option value="">Choose a value</option>
                            {selectedFieldMeta.picklistValues.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                                {opt.label !== opt.value
                                  ? ` (${opt.value})`
                                  : ""}
                              </option>
                            ))}
                          </select>
                        </label>
                      </>
                    ) : (
                      <>
                        <label>
                          Value when opted in
                          <input
                            required
                            maxLength={255}
                            list="sf-target-picklist-values"
                            disabled={!!busy}
                            value={optedInValue}
                            placeholder="e.g. Opted In"
                            onChange={(event) =>
                              setOptedInValue(event.target.value)
                            }
                          />
                        </label>
                        <label>
                          Value when opted out
                          <input
                            required
                            maxLength={255}
                            list="sf-target-picklist-values"
                            disabled={!!busy}
                            value={optedOutValue}
                            placeholder="e.g. Opted Out"
                            onChange={(event) =>
                              setOptedOutValue(event.target.value)
                            }
                          />
                        </label>
                        {selectedFieldMeta.picklistValues.length ? (
                          <datalist id="sf-target-picklist-values">
                            {selectedFieldMeta.picklistValues.map((opt) => (
                              <option key={opt.value} value={opt.value} />
                            ))}
                          </datalist>
                        ) : null}
                      </>
                    )}
                  </div>
                )}

                {fieldName && optedInValue && optedOutValue && (
                  <div className="preference-mapping-preview" role="status">
                    <strong>Two-way mapping summary:</strong> Opting in sets{" "}
                    <code>
                      {objectName}.{fieldName}
                    </code>{" "}
                    to <code>{optedInValue}</code>; opting out sets it to{" "}
                    <code>{optedOutValue}</code>
                    {objectName !== "Contact" && contactField
                      ? matchField && matchValue
                        ? ` on the ${objectName} record linked via ${contactField} where ${matchField} = “${matchValue}” (created automatically if missing).`
                        : ` on the ${objectName} record linked via ${contactField} (created automatically if missing).`
                      : "."}{" "}
                    Changes made by staff in Salesforce will also update
                    MitoNews.
                  </div>
                )}
              </>
            )
          )}

          <div className="preference-mapping-footer">
            <Button
              type="submit"
              busy={busy === "save-mapping"}
              disabled={
                !!busy ||
                loadingFields ||
                !fieldName ||
                !optedInValue.trim() ||
                !optedOutValue.trim() ||
                (objectName !== "Contact" && !contactField) ||
                (Boolean(matchField) && !matchValue.trim())
              }
            >
              Save mapping
            </Button>
            {existingForActive && (
              <Button
                type="button"
                variant="ghost"
                busy={busy === "delete-mapping"}
                disabled={!!busy}
                onClick={() => void removeMapping()}
              >
                <Trash2 size={15} /> Remove mapping
              </Button>
            )}
          </div>
        </form>
      </dialog>
    </section>
  );
}
