"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { templateMediaProvider } from "./template-media";
import { api, Button, Heading, Loading, Notice } from "./common";
import { PreferenceSalesforceSync } from "./preference-salesforce-sync";

type Category = {
  id: string;
  title: string;
  description: string;
  imageUrl?: string | null;
  optedIn?: boolean;
  recorded?: boolean;
};
type State = {
  categories: Category[];
  audiences: {
    id: string;
    name: string;
    runs: { id: string; processed: number }[];
  }[];
  contacts: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
  }[];
  events: {
    id: string;
    email: string;
    categoryId: string | null;
    optedIn: boolean | null;
    source: string;
    createdAt: string;
  }[];
};
type ContactState = {
  email: string;
  globallyUnsubscribed: boolean;
  categories: Category[];
};

export function Preferences() {
  const [state, setState] = useState<State | null>(null);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<ContactState | null>(null);
  const contactDialog = useRef<HTMLDialogElement>(null);
  const [contactEmail, setContactEmail] = useState("");
  const titleInput = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState("");
  const [title, setTitle] = useState("");
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [audienceId, setAudienceId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [optedIn, setOptedIn] = useState(true);
  const [preview, setPreview] = useState<{
    count: number;
    runId: string;
    audienceId: string;
    categoryId: string;
    optedIn: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async (q: string) => {
    setState(
      await api(
        `preferences?q=${encodeURIComponent(q)}`,
        "GET",
        undefined,
        AbortSignal.timeout(15000),
      ),
    );
    setError("");
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(
      () =>
        load(search).catch((cause) =>
          setError(
            cause.name === "TimeoutError"
              ? "Preferences took too long to load. Try again."
              : cause.message,
          ),
        ),
      search ? 300 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [search, load]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveCategory() {
    await run(async () => {
      const saved: Category = await api(
        editing
          ? `preferences/categories/${editing}`
          : "preferences/categories",
        editing ? "PATCH" : "POST",
        { title, description, imageUrl },
      );
      setEditing("");
      setTitle("");
      setDescription("");
      setImageUrl(null);
      setState(
        (current) =>
          current && {
            ...current,
            categories: [
              ...current.categories.filter((item) => item.id !== saved.id),
              saved,
            ].sort((a, b) => a.title.localeCompare(b.title)),
          },
      );
      setMessage(`Saved “${saved.title}”.`);
    });
  }

  const [draft, setDraft] = useState<Record<string, boolean>>({});
  async function openContact(email: string) {
    setSelected(null);
    setDraft({});
    setContactEmail(email);
    contactDialog.current?.showModal();
    await run(async () => {
      setSelected(
        await api(`preferences/contact?email=${encodeURIComponent(email)}`),
      );
    });
  }

  async function saveContact() {
    if (!selected) return;
    await run(async () => {
      await api("preferences/contact", "PUT", {
        email: selected.email,
        choices: Object.entries(draft).map(([categoryId, optedIn]) => ({
          categoryId,
          optedIn,
        })),
      });
      contactDialog.current?.close();
      setMessage("Preferences saved.");
      await load(search);
    });
  }

  async function previewBulk() {
    const selection = { audienceId, categoryId, optedIn };
    await run(async () => {
      const result = await api("preferences/bulk/preview", "POST", selection);
      setPreview({ ...result, ...selection });
    });
  }

  async function applyBulk() {
    if (
      !preview ||
      preview.audienceId !== audienceId ||
      preview.categoryId !== categoryId ||
      preview.optedIn !== optedIn ||
      !window.confirm(
        `Update ${preview.count.toLocaleString()} contact preferences?`,
      )
    )
      return;
    await run(async () => {
      const result = await api("preferences/bulk", "POST", {
        audienceId: preview.audienceId,
        categoryId: preview.categoryId,
        optedIn: preview.optedIn,
        runId: preview.runId,
      });
      setPreview(null);
      await load(search);
      setMessage(`${result.changed.toLocaleString()} preferences updated.`);
    });
  }

  if (!state)
    return error ? (
      <div className="preferences-page">
        <Heading title="Preferences" />
        <Notice message={error} />
        <Button
          type="button"
          onClick={() =>
            void load(search).catch((cause) => setError(cause.message))
          }
        >
          Try again
        </Button>
      </div>
    ) : (
      <Loading />
    );
  return (
    <div className="preferences-page">
      <div className="preferences-heading">
        <Heading title="Preferences" />
        <p>Manage email categories and the choices people have made.</p>
      </div>
      {!contactEmail && <Notice message={error} />}
      {!contactEmail && <Notice message={message} success />}
      <section className="card preference-card preference-categories">
        <div className="preference-card-heading">
          <h2>Categories</h2>
          <span>{state.categories.length}</span>
        </div>
        <p>These titles and descriptions appear on the subscriber page.</p>
        {state.categories.length ? (
          <ul className="preference-category-list">
            {state.categories.map((category) => (
              <li key={category.id}>
                <div>
                  <strong>{category.title}</strong>
                  <p>{category.description}</p>
                </div>
                <button
                  className="button secondary"
                  type="button"
                  disabled={busy}
                  aria-label={`Edit ${category.title}`}
                  onClick={() => {
                    titleInput.current?.focus();
                    setEditing(category.id);
                    setTitle(category.title);
                    setDescription(category.description);
                    setImageUrl(category.imageUrl ?? null);
                  }}
                >
                  Edit
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="preference-empty">No categories yet.</p>
        )}
      </section>
      <form
        className="card preference-card preference-category-form"
        onSubmit={(event) => {
          event.preventDefault();
          void saveCategory();
        }}
      >
        <h2>{editing ? "Edit category" : "Add a category"}</h2>
        <label>
          Title{" "}
          <input
            required
            ref={titleInput}
            maxLength={120}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <label>
          Short description{" "}
          <input
            required
            maxLength={300}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <label>
          Category image (optional)
          <input
            type="file"
            accept="image/jpeg,image/png,image/gif,image/webp"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file)
                void run(async () => {
                  const provider = templateMediaProvider();
                  if (typeof provider.create !== "function")
                    throw new Error("Image upload unavailable.");
                  const asset = await provider.create({ file });
                  setImageUrl(asset.url);
                });
            }}
          />
        </label>
        {imageUrl && (
          <div className="preference-actions">
            <img
              className="preference-thumbnail"
              src={imageUrl}
              alt="Category image preview"
            />
            <button
              type="button"
              disabled={busy}
              className="button ghost"
              onClick={() => setImageUrl(null)}
            >
              Remove image
            </button>
          </div>
        )}
        <div className="preference-actions">
          <Button disabled={busy}>
            {editing ? "Save changes" : "Add category"}
          </Button>
          {editing && (
            <button
              className="button ghost"
              type="button"
              onClick={() => {
                setEditing("");
                setTitle("");
                setDescription("");
                setImageUrl(null);
              }}
            >
              Cancel
            </button>
          )}
        </div>
      </form>
      <PreferenceSalesforceSync
        categories={state.categories}
        onSyncComplete={() => load(search)}
      />
      <section className="card preference-card preference-individual">
        <div className="preference-card-heading">
          <h2>Individual preferences</h2>
        </div>
        <p>Find a contact to see or update their category choices.</p>
        <label>
          Search contacts{" "}
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Name or email"
          />
        </label>
        {search.length >= 2 &&
          (state.contacts.length ? (
            <ul className="preference-contact-results">
              {state.contacts.map((contact) => (
                <li key={contact.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void openContact(contact.email)}
                  >
                    <strong>
                      {[contact.firstName, contact.lastName]
                        .filter(Boolean)
                        .join(" ") || contact.email}
                    </strong>
                    <small>{contact.email}</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="preference-empty">No contacts match that search.</p>
          ))}
        <dialog
          className="modal preference-selected-contact"
          ref={contactDialog}
          aria-labelledby="contact-preferences-title"
          onCancel={(event) => {
            if (busy && selected) event.preventDefault();
          }}
          onClose={() => {
            setContactEmail("");
            setSelected(null);
          }}
        >
          <div className="modal-header">
            <h2 id="contact-preferences-title">Individual preferences</h2>
            <button
              type="button"
              className="button secondary"
              disabled={busy && !!selected}
              onClick={() => contactDialog.current?.close()}
            >
              {Object.keys(draft).length ? "Discard changes" : "Close"}
            </button>
          </div>
          <strong>{contactEmail}</strong>
          <p>Saved choices apply to every contact with this email address.</p>
          <Notice message={error} />
          <Notice message={message} success />
          {!selected && busy && <Loading />}
          {selected && (
            <>
              {selected.globallyUnsubscribed && (
                <p role="status">
                  Globally unsubscribed. Category opt-ins do not restore
                  marketing consent.
                </p>
              )}
              {selected.categories.map((category) => (
                <label key={category.id} className="preference-choice-row">
                  <span>{category.title}</span>
                  <select
                    value={
                      category.id in draft
                        ? draft[category.id]
                          ? "in"
                          : "out"
                        : category.recorded
                          ? category.optedIn
                            ? "in"
                            : "out"
                          : "unset"
                    }
                    disabled={busy}
                    onChange={(event) => {
                      const value = event.target.value;
                      const next = { ...draft };
                      if (
                        value === "unset" ||
                        (category.recorded &&
                          category.optedIn === (value === "in"))
                      )
                        delete next[category.id];
                      else next[category.id] = value === "in";
                      setDraft(next);
                    }}
                  >
                    <option value="unset" disabled={category.recorded}>
                      No choice recorded
                    </option>
                    <option value="in">Opted in</option>
                    <option value="out">Opted out</option>
                  </select>
                </label>
              ))}
              <div className="preference-actions">
                <Button
                  type="button"
                  disabled={busy || !Object.keys(draft).length}
                  onClick={() => void saveContact()}
                >
                  {busy ? "Saving…" : "Save changes"}
                </Button>
              </div>
            </>
          )}
        </dialog>
      </section>
      <section className="card preference-card preference-bulk">
        <div className="preference-card-heading">
          <h2>Update an audience</h2>
        </div>
        <p>
          Bulk opt-ins add only unset choices. Existing category opt-outs and
          global unsubscribes stay in place. Counts are unique email addresses
          because campaigns send once per address.
        </p>
        <div className="preference-bulk-fields">
          <label>
            Audience{" "}
            <select
              value={audienceId}
              onChange={(event) => {
                setAudienceId(event.target.value);
                setPreview(null);
              }}
            >
              <option value="">Choose an audience</option>
              {state.audiences.map((audience) => (
                <option
                  key={audience.id}
                  value={audience.id}
                  disabled={!audience.runs.length}
                >
                  {audience.name}
                  {audience.runs.length
                    ? ` (${audience.runs[0].processed.toLocaleString()} in latest snapshot)`
                    : " (pull needed)"}
                </option>
              ))}
            </select>
          </label>
          <label>
            Category{" "}
            <select
              value={categoryId}
              onChange={(event) => {
                setCategoryId(event.target.value);
                setPreview(null);
              }}
            >
              <option value="">Choose a category</option>
              {state.categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Choice{" "}
            <select
              value={optedIn ? "in" : "out"}
              onChange={(event) => {
                setOptedIn(event.target.value === "in");
                setPreview(null);
              }}
            >
              <option value="in">Opt in</option>
              <option value="out">Opt out</option>
            </select>
          </label>
        </div>
        <div className="preference-actions">
          <Button
            type="button"
            disabled={busy || !audienceId || !categoryId}
            onClick={() => void previewBulk()}
          >
            Preview changes
          </Button>
        </div>
        {preview &&
          preview.audienceId === audienceId &&
          preview.categoryId === categoryId &&
          preview.optedIn === optedIn && (
            <div className="preference-bulk-preview" role="status">
              <p>
                <strong>{preview.count.toLocaleString()}</strong> email
                addresses would change.
              </p>
              <Button
                type="button"
                disabled={busy || !preview.count}
                onClick={() => void applyBulk()}
              >
                Confirm update
              </Button>
            </div>
          )}
      </section>
      <section className="card preference-card preference-activity">
        <div className="preference-card-heading">
          <h2>Recent changes</h2>
        </div>
        {state.events.length ? (
          <ul className="preference-event-list">
            {state.events.map((event) => (
              <li key={event.id}>
                <span>
                  <strong>{event.email}</strong>
                  <small>
                    {event.categoryId
                      ? (state.categories.find(
                          (item) => item.id === event.categoryId,
                        )?.title ?? "Category")
                      : "All marketing"}
                  </small>
                </span>
                <span>
                  {event.optedIn === null
                    ? "Unsubscribed"
                    : event.optedIn
                      ? "Opted in"
                      : "Opted out"}
                </span>
                <span>{event.source.replaceAll("_", " ")}</span>
                <time dateTime={event.createdAt}>
                  {new Date(event.createdAt).toLocaleString()}
                </time>
              </li>
            ))}
          </ul>
        ) : (
          <p className="preference-empty">
            No preference changes recorded yet.
          </p>
        )}
      </section>
    </div>
  );
}
