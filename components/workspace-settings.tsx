"use client";
import { useEffect, useState } from "react";
import { Clock3, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { timeZones } from "@/lib/time-zone";
import { templateMediaProvider } from "./template-media";
import { useDate, useTimeZone } from "./time-zone";
import { api, Button, Heading, Loading, Notice } from "./common";

type Settings = {
  businessName: string | null;
  logoUrl: string | null;
  timeZone: string;
  retentionDays: number;
  audienceFreshnessDays: number;
  lastRunAt?: string;
  lastDeleted: number;
  error?: string;
  schedulerReady: boolean;
};

export function WorkspaceSettings() {
  const date = useDate();
  const { setTimeZone: setCurrentTimeZone } = useTimeZone();
  const router = useRouter();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [businessName, setBusinessName] = useState("");
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [timeZone, setTimeZone] = useState("Australia/Sydney");
  const [retentionDays, setRetentionDays] = useState("90");
  const [audienceFreshnessDays, setAudienceFreshnessDays] = useState("3");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    api("settings")
      .then((value: Settings) => {
        setSettings(value);
        setBusinessName(value.businessName ?? "");
        setLogoUrl(value.logoUrl);
        setTimeZone(value.timeZone);
        setRetentionDays(String(value.retentionDays));
        setAudienceFreshnessDays(String(value.audienceFreshnessDays));
      })
      .catch((cause) => setError(cause.message));
  }, []);

  async function save() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const value = await api("settings", "PUT", {
        businessName: businessName.trim() || null,
        logoUrl,
        retentionDays: Number(retentionDays),
        audienceFreshnessDays: Number(audienceFreshnessDays),
        timeZone,
      });
      setSettings(value);
      setTimeZone(value.timeZone);
      setCurrentTimeZone(value.timeZone);
      router.refresh();
      setRetentionDays(String(value.retentionDays));
      setAudienceFreshnessDays(String(value.audienceFreshnessDays));
      setMessage("Settings saved.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Heading title="Settings" />
      <Notice message={error} />
      <Notice message={message} success />
      {!settings ? (
        <Loading />
      ) : (
        <section className="card settings-card">
          <div className="section-toolbar">
            <div>
              <h2>Workspace settings</h2>
              <p>
                Manage subscriber branding, time zone, audience freshness and
                contact retention.
              </p>
            </div>
            <span className="row-icon">
              <Clock3 size={18} />
            </span>
          </div>
          <div className="settings-fields">
            <label>
              Business name
              <input
                disabled={busy}
                maxLength={120}
                placeholder="Mito Foundation"
                value={businessName}
                onChange={(event) => {
                  setBusinessName(event.target.value);
                  setMessage("");
                }}
              />
              <small>Shown on the subscriber preferences page.</small>
            </label>
            <div>
              <label>
                Business logo
                <input
                  type="file"
                  disabled={busy}
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={async (event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file) return;
                    setBusy(true);
                    setMessage("");
                    setError("");
                    try {
                      const provider = templateMediaProvider();
                      if (typeof provider.create !== "function")
                        throw new Error("Logo upload unavailable.");
                      const asset = await provider.create({ file });
                      setLogoUrl(asset.url);
                      setMessage("Logo uploaded. Save settings to publish it.");
                    } catch (cause) {
                      setError((cause as Error).message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              </label>
              {logoUrl && (
                <div>
                  <img
                    className="business-logo"
                    src={logoUrl}
                    alt="Business logo preview"
                  />
                  <button
                    className="button ghost"
                    disabled={busy}
                    onClick={() => {
                      setLogoUrl(null);
                      setMessage("");
                    }}
                  >
                    Remove logo
                  </button>
                </div>
              )}
            </div>
            <label>
              Workspace time zone
              <select
                value={timeZone}
                onChange={(event) => {
                  setTimeZone(event.target.value);
                  setMessage("");
                }}
              >
                {timeZones.map((zone) => (
                  <option key={zone} value={zone}>
                    {zone.replace("_", " ")}
                  </option>
                ))}
              </select>
              <small>
                Sydney time adjusts automatically for daylight saving.
              </small>
            </label>
            <label>
              Refresh audiences older than
              <input
                type="number"
                min={1}
                max={365}
                required
                value={audienceFreshnessDays}
                onChange={(event) => {
                  setAudienceFreshnessDays(event.target.value);
                  setMessage("");
                }}
              />
              <small>
                Days. Campaigns refresh stale selected audiences from their
                source before sending.
              </small>
            </label>
            <label>
              Remove contacts after
              <input
                type="number"
                min={1}
                max={3650}
                required
                value={retentionDays}
                onChange={(event) => {
                  setRetentionDays(event.target.value);
                  setMessage("");
                }}
              />
              <small>Days since the most recent campaign send.</small>
            </label>
            <div className="connected-details">
              <p>
                <strong>Last cleanup:</strong> {date(settings.lastRunAt)}
              </p>
              <p>
                <strong>Removed in that batch:</strong> {settings.lastDeleted}
              </p>
              <p>
                <strong>Scheduled worker:</strong>{" "}
                {settings.schedulerReady ? "Ready" : "CRON_SECRET not set"}
              </p>
            </div>
            {settings.error ? (
              <div className="wide-field">
                <Notice message={`Last cleanup failed: ${settings.error}`} />
              </div>
            ) : null}
          </div>
          <div className="settings-actions">
            <small>
              Audience freshness: 1–365 days. Retention: 1–3,650 days.
            </small>
            <Button busy={busy} onClick={() => void save()}>
              Save settings
            </Button>
          </div>
        </section>
      )}
      <div className="settings-note">
        <ShieldCheck size={18} />
        <p>
          <strong>Consent remains protected.</strong> Active campaign contacts
          are never removed. Before deleting an inactive Resend contact, Force
          Multiplier records any Resend unsubscribe in its suppression ledger.
          Contacts deleted from Resend can be created again by a future send.
        </p>
      </div>
    </>
  );
}
