"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Archive, Plus, Search, Sparkles, Trash2 } from "lucide-react";
import { api, Button, Empty, Heading, Loading, Notice } from "../common";
import { useDate } from "../time-zone";

type JourneySummary = {
  id: string;
  name: string;
  description: string;
  status: string;
  triggerType: string;
  stepCount: number;
  versionNumber: number;
  publishedAt: string | null;
  updatedAt: string;
  lastError: string | null;
  metrics: {
    totalEntered: number;
    active: number;
    completed: number;
    exited: number;
    goals: number;
    sent: number;
    delivered: number;
    opened: number;
    clicked: number;
    openRate: number;
    clickRate: number;
  };
};

type BlueprintOption = {
  id: "blank" | "welcome" | "event_coaching" | "donor_thank_you";
  name: string;
  description: string;
};

const TRIGGER_LABELS: Record<string, string> = {
  audience: "Audience membership",
  contact_mirror_rule: "Salesforce Contact fields",
  funraisin_registration: "Funraisin registration",
  funraisin_donation: "Funraisin donation",
  campaign_engagement: "Email open / click",
  manual: "Manual enrollment",
};

const STATUS_BADGE: Record<string, { label: string; tone: string }> = {
  draft: { label: "Draft", tone: "" },
  active: { label: "Active", tone: "green" },
  paused: { label: "Paused", tone: "amber" },
  draining: { label: "Stopping entries", tone: "amber" },
  archived: { label: "Archived", tone: "" },
};

export function JourneysList() {
  const router = useRouter();
  const date = useDate();
  const [rows, setRows] = useState<JourneySummary[] | null>(null);
  const [blueprints, setBlueprints] = useState<BlueprintOption[]>([]);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [blueprintId, setBlueprintId] =
    useState<BlueprintOption["id"]>("welcome");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function load(q = search, s = status) {
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set("q", q.trim());
      if (s !== "all") params.set("status", s);
      const data = await api(`journeys?${params.toString()}`);
      setRows(data);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    void load();
    api("journeys/options")
      .then((opts) => setBlueprints(opts.blueprints || []))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy("create");
    setError("");
    try {
      const created = await api("journeys", "POST", {
        name: name.trim(),
        description: description.trim(),
        blueprintId,
      });
      router.push(`/journeys/${created.id}`);
    } catch (cause) {
      setError((cause as Error).message);
      setBusy("");
    }
  }

  async function handleDeleteOrArchive(journey: JourneySummary) {
    const hasSent = journey.metrics.sent > 0;
    const ok = window.confirm(
      hasSent
        ? `Archive "${journey.name}"? Active enrollments will be stopped and delivery history will be preserved.`
        : `Delete draft journey "${journey.name}"?`,
    );
    if (!ok) return;
    setBusy(journey.id);
    setError("");
    try {
      if (hasSent) {
        await api(`journeys/${journey.id}/status`, "POST", {
          action: "archive",
        });
      } else {
        await api(`journeys/${journey.id}`, "DELETE");
      }
      await load();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="journeys-page">
      <Heading
        title="Journeys"
        action={
          <Button
            variant="primary"
            onClick={() => {
              setCreating((v) => !v);
              setError("");
            }}
          >
            <Plus size={16} /> New journey
          </Button>
        }
      />
      <p className="journey-page-sub">
        Build automated multi-step email flows triggered by Salesforce fields,
        Audiences, Funraisin events, or email engagement.
      </p>

      <Notice message={error} />

      {creating && (
        <form className="card journey-create-card" onSubmit={handleCreate}>
          <div className="journey-create-head">
            <div>
              <h2>Create a journey</h2>
              <p>Choose a starting blueprint or start from scratch.</p>
            </div>
            <Button
              type="button"
              onClick={() => setCreating(false)}
              disabled={busy === "create"}
            >
              Cancel
            </Button>
          </div>

          <div className="journey-blueprint-grid">
            {(blueprints.length
              ? blueprints
              : [
                  {
                    id: "blank" as const,
                    name: "Blank journey",
                    description: "Start clean with a single email step.",
                  },
                  {
                    id: "welcome" as const,
                    name: "Supporter welcome series",
                    description:
                      "Welcome email, 3-day wait, then open-based branch.",
                  },
                  {
                    id: "event_coaching" as const,
                    name: "Funraisin event coaching",
                    description:
                      "Welcome new entrants and share fundraising tips.",
                  },
                  {
                    id: "donor_thank_you" as const,
                    name: "Donor thank you & impact",
                    description:
                      "Immediate thank you followed by an impact update.",
                  },
                ]
            ).map((bp) => (
              <button
                key={bp.id}
                type="button"
                className={`journey-blueprint-option${blueprintId === bp.id ? " active" : ""}`}
                onClick={() => setBlueprintId(bp.id)}
              >
                <span className="journey-blueprint-title">
                  <Sparkles size={15} /> {bp.name}
                </span>
                <small>{bp.description}</small>
              </button>
            ))}
          </div>

          <div className="journey-create-fields">
            <label>
              Journey name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Bloody Long Walk 2026 Entrant Onboarding"
                required
                autoFocus
              />
            </label>
            <label>
              Description (optional)
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Internal notes on goal and audience"
              />
            </label>
          </div>

          <div className="journey-create-actions">
            <Button
              type="submit"
              variant="primary"
              disabled={busy === "create" || !name.trim()}
            >
              {busy === "create" ? "Creating..." : "Create journey"}
            </Button>
          </div>
        </form>
      )}

      <div className="journey-toolbar">
        <div className="journey-filter-tabs" role="tablist">
          {(["all", "active", "draft", "paused", "archived"] as const).map(
            (tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={status === tab}
                className={`journey-tab${status === tab ? " active" : ""}`}
                onClick={() => setStatus(tab)}
              >
                {tab === "all" ? "All" : tab[0]!.toUpperCase() + tab.slice(1)}
              </button>
            ),
          )}
        </div>
        <form
          className="journey-search-form"
          onSubmit={(e) => {
            e.preventDefault();
            void load(search, status);
          }}
        >
          <Search size={15} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search journeys..."
          />
        </form>
      </div>

      {rows === null ? (
        <Loading />
      ) : !rows.length ? (
        <Empty
          title="No journeys yet"
          description="Create your first automated email journey to welcome supporters, coach event participants, or follow up on engagement."
        >
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus size={16} /> New journey
          </Button>
        </Empty>
      ) : (
        <div className="journey-list">
          {rows.map((row) => {
            const badge = STATUS_BADGE[row.status] ?? {
              label: row.status,
              tone: "",
            };
            return (
              <div key={row.id} className="card journey-row-card">
                <div className="journey-row-main">
                  <div className="journey-row-title-line">
                    <Link
                      href={`/journeys/${row.id}`}
                      className="journey-row-link"
                    >
                      {row.name}
                    </Link>
                    <span
                      className={`badge${badge.tone ? ` ${badge.tone}` : ""}`}
                    >
                      {badge.label}
                    </span>
                    <span className="journey-meta-pill">
                      v{row.versionNumber}
                    </span>
                  </div>
                  {row.description && (
                    <p className="journey-row-desc">{row.description}</p>
                  )}
                  <div className="journey-row-sub">
                    <span>
                      Trigger:{" "}
                      {TRIGGER_LABELS[row.triggerType] ?? row.triggerType}
                    </span>
                    <span>·</span>
                    <span>
                      {row.stepCount} {row.stepCount === 1 ? "step" : "steps"}
                    </span>
                    <span>·</span>
                    <span>Updated {date(row.updatedAt)}</span>
                  </div>
                  {row.lastError && (
                    <div className="journey-row-error">{row.lastError}</div>
                  )}
                </div>

                <div className="journey-row-stats">
                  <div>
                    <strong>{row.metrics.active.toLocaleString()}</strong>
                    <small>Active</small>
                  </div>
                  <div>
                    <strong>{row.metrics.totalEntered.toLocaleString()}</strong>
                    <small>Entered</small>
                  </div>
                  <div>
                    <strong>{row.metrics.sent.toLocaleString()}</strong>
                    <small>Sent</small>
                  </div>
                  <div>
                    <strong>{row.metrics.openRate}%</strong>
                    <small>Opens</small>
                  </div>
                  <div>
                    <strong>{row.metrics.clickRate}%</strong>
                    <small>Clicks</small>
                  </div>
                </div>

                <div className="journey-row-actions">
                  <Link href={`/journeys/${row.id}`} className="btn">
                    Open
                  </Link>
                  <button
                    type="button"
                    className="btn-icon"
                    title={
                      row.metrics.sent > 0
                        ? "Archive journey"
                        : "Delete journey"
                    }
                    disabled={busy === row.id}
                    onClick={() => void handleDeleteOrArchive(row)}
                  >
                    {row.metrics.sent > 0 ? (
                      <Archive size={15} />
                    ) : (
                      <Trash2 size={15} />
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
