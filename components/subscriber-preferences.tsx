"use client";
import { useEffect, useState } from "react";

type State = {
  email: string;
  globallyUnsubscribed: boolean;
  categories: {
    id: string;
    title: string;
    description: string;
    imageUrl: string | null;
    optedIn: boolean;
    recorded: boolean;
  }[];
};

export function SubscriberPreferences({
  token,
  businessName,
  logoUrl,
}: {
  token: string;
  businessName?: string | null;
  logoUrl?: string | null;
}) {
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    fetch(`/api/email-preferences?token=${encodeURIComponent(token)}`, {
      cache: "no-store",
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        setState(data);
      })
      .catch((cause) => setError(cause.message));
  }, [token]);

  async function update(payload: Record<string, unknown>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/email-preferences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, token }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setState(data);
      setMessage("Your preferences have been saved.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="subscriber-preferences">
      <header className="subscriber-header">
        {(businessName || logoUrl) && (
          <div className="subscriber-brand">
            {logoUrl && (
              <img
                className="business-logo"
                src={logoUrl}
                alt={businessName ? "" : "Business logo"}
              />
            )}{" "}
            {businessName && <strong>{businessName}</strong>}
          </div>
        )}
        <h1>Manage email preferences</h1>
        <p>Choose which updates you would like to receive.</p>
      </header>
      <div className="subscriber-body">
        {error && (
          <p className="subscriber-message" role="alert">
            {error}
          </p>
        )}
        {message && (
          <p className="subscriber-message success" role="status">
            {message}
          </p>
        )}
        {!state && !error && <p role="status">Loading your preferences…</p>}
        {state && (
          <>
            <p className="subscriber-email">
              Preferences for <strong>{state.email}</strong>
            </p>
            {state.globallyUnsubscribed && (
              <p className="subscriber-message" role="status">
                You are unsubscribed from all marketing emails. Choosing a
                category here does not remove that unsubscribe. Contact us if
                you want to resubscribe.
              </p>
            )}
            <div className="subscriber-category-list">
              {state.categories.map((category) => (
                <div key={category.id} className="subscriber-category">
                  <div className="subscriber-category-summary">
                    {category.imageUrl && (
                      <img
                        className="preference-thumbnail"
                        src={category.imageUrl}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={(event) => {
                          event.currentTarget.hidden = true;
                        }}
                      />
                    )}
                    <div>
                      <h2>{category.title}</h2>
                      <p>{category.description}</p>
                    </div>
                  </div>
                  <label>
                    Email choice
                    <select
                      aria-label={`${category.title} email choice`}
                      value={
                        category.recorded
                          ? category.optedIn
                            ? "in"
                            : "out"
                          : "unset"
                      }
                      disabled={busy}
                      onChange={(event) =>
                        void update({
                          action: "category",
                          categoryId: category.id,
                          optedIn: event.target.value === "in",
                        })
                      }
                    >
                      <option value="unset" disabled>
                        No choice recorded
                      </option>
                      <option value="in">Send me these emails</option>
                      <option value="out">Do not send me these emails</option>
                    </select>
                  </label>
                </div>
              ))}
            </div>
            {!state.categories.length && (
              <p>No email categories are available yet.</p>
            )}
            <div className="subscriber-unsubscribe">
              <button
                className="button secondary"
                type="button"
                disabled={busy || state.globallyUnsubscribed}
                onClick={() => {
                  if (window.confirm("Unsubscribe from all marketing emails?"))
                    void update({ action: "unsubscribe_all" });
                }}
              >
                Unsubscribe from all marketing emails
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
