"use client";
import { useEffect, useState } from "react";

type State = {
  email: string;
  globallyUnsubscribed: boolean;
  categories: {
    id: string;
    title: string;
    description: string;
    optedIn: boolean;
    recorded: boolean;
  }[];
};

export function SubscriberPreferences({ token }: { token: string }) {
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
      <h1>Manage email preferences</h1>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!state && !error && <p role="status">Loading your preferences…</p>}
      {state && (
        <>
          <p>
            Preferences for <strong>{state.email}</strong>
          </p>
          {state.globallyUnsubscribed && (
            <p role="status">
              You are unsubscribed from all marketing emails. Choosing a
              category here does not remove that unsubscribe. Contact us if you
              want to resubscribe.
            </p>
          )}
          {state.categories.map((category) => (
            <div key={category.id} className="subscriber-category">
              <label>
                <strong>{category.title}</strong>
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
              <p>{category.description}</p>
            </div>
          ))}
          {!state.categories.length && (
            <p>No email categories are available yet.</p>
          )}
          <hr />
          <button
            type="button"
            disabled={busy || state.globallyUnsubscribed}
            onClick={() => {
              if (window.confirm("Unsubscribe from all marketing emails?"))
                void update({ action: "unsubscribe_all" });
            }}
          >
            Unsubscribe from all marketing emails
          </button>
        </>
      )}
    </main>
  );
}
