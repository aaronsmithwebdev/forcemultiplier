"use client";
import { useCallback, useEffect, useState } from "react";
import { api, Button, Heading, Loading, Notice } from "./common";

type Category = {
  id: string;
  title: string;
  description: string;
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
  const [editing, setEditing] = useState("");
  const [title, setTitle] = useState("");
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
    setState(await api(`preferences?q=${encodeURIComponent(q)}`));
  }, []);
  useEffect(() => {
    load("").catch((cause) => setError(cause.message));
  }, [load]);
  useEffect(() => {
    const timer = window.setTimeout(
      () => load(search).catch((cause) => setError(cause.message)),
      300,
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
      await api(
        editing
          ? `preferences/categories/${editing}`
          : "preferences/categories",
        editing ? "PATCH" : "POST",
        { title, description },
      );
      setEditing("");
      setTitle("");
      setDescription("");
      await load(search);
      setMessage("Category saved.");
    });
  }

  async function openContact(email: string) {
    await run(async () => {
      setSelected(
        await api(`preferences/contact?email=${encodeURIComponent(email)}`),
      );
    });
  }

  async function changeContact(categoryId: string, next: boolean) {
    if (!selected) return;
    await run(async () => {
      setSelected(
        await api("preferences/contact", "PUT", {
          email: selected.email,
          categoryId,
          optedIn: next,
        }),
      );
      await load(search);
      setMessage("Preference saved.");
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

  if (!state) return <Loading />;
  return (
    <div>
      <Heading title="Preferences" />
      <Notice message={error} />
      <Notice message={message} success />
      <section className="card">
        <h2>Categories</h2>
        <p>
          Subscribers see each title and description. A person is included in a
          category only after an opt-in is recorded.
        </p>
        <ul>
          {state.categories.map((category) => (
            <li key={category.id}>
              <strong>{category.title}</strong> — {category.description}{" "}
              <button
                type="button"
                onClick={() => {
                  setEditing(category.id);
                  setTitle(category.title);
                  setDescription(category.description);
                }}
              >
                Edit
              </button>
            </li>
          ))}
        </ul>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void saveCategory();
          }}
        >
          <label>
            Title{" "}
            <input
              required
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
          <Button disabled={busy}>
            {editing ? "Save category" : "Add category"}
          </Button>
          {editing && (
            <button
              type="button"
              onClick={() => {
                setEditing("");
                setTitle("");
                setDescription("");
              }}
            >
              Cancel
            </button>
          )}
        </form>
      </section>
      <section className="card">
        <h2>Individual preferences</h2>
        <label>
          Search existing contacts{" "}
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Name or email"
          />
        </label>
        {search.length >= 2 && (
          <ul>
            {state.contacts.map((contact) => (
              <li key={contact.id}>
                <button
                  type="button"
                  onClick={() => void openContact(contact.email)}
                >
                  {[contact.firstName, contact.lastName]
                    .filter(Boolean)
                    .join(" ") || contact.email}{" "}
                  — {contact.email}
                </button>
              </li>
            ))}
          </ul>
        )}
        {selected && (
          <div>
            <h3>{selected.email}</h3>
            {selected.globallyUnsubscribed && (
              <p role="status">
                Globally unsubscribed. Category opt-ins do not restore marketing
                consent.
              </p>
            )}
            {selected.categories.map((category) => (
              <label key={category.id}>
                {category.title}
                <select
                  value={
                    category.recorded
                      ? category.optedIn
                        ? "in"
                        : "out"
                      : "unset"
                  }
                  disabled={busy}
                  onChange={(event) =>
                    void changeContact(category.id, event.target.value === "in")
                  }
                >
                  <option value="unset" disabled>
                    No choice recorded
                  </option>
                  <option value="in">Opted in</option>
                  <option value="out">Opted out</option>
                </select>
              </label>
            ))}
          </div>
        )}
      </section>
      <section className="card">
        <h2>Update an audience</h2>
        <p>
          Bulk opt-ins add only unset choices. Existing category opt-outs and
          global unsubscribes stay in place. Counts are unique email addresses
          because campaigns send once per address.
        </p>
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
        <Button
          type="button"
          disabled={busy || !audienceId || !categoryId}
          onClick={() => void previewBulk()}
        >
          Preview affected contacts
        </Button>
        {preview &&
          preview.audienceId === audienceId &&
          preview.categoryId === categoryId &&
          preview.optedIn === optedIn && (
            <div role="status">
              <p>
                {preview.count.toLocaleString()} email addresses would change.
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
      <section className="card">
        <h2>Recent changes</h2>
        <ul>
          {state.events.map((event) => (
            <li key={event.id}>
              {new Date(event.createdAt).toLocaleString()} · {event.email} ·{" "}
              {event.categoryId
                ? (state.categories.find((item) => item.id === event.categoryId)
                    ?.title ?? "Category")
                : "All marketing"}{" "}
              ·{" "}
              {event.optedIn === null
                ? "Unsubscribed"
                : event.optedIn
                  ? "Opted in"
                  : "Opted out"}{" "}
              · {event.source}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
