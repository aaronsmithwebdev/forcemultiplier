"use client";
import { useEffect, useRef, useState } from "react";
import { Copy, Eye, X } from "lucide-react";
import { archivePreviewDocument } from "@/lib/archive-preview";
import { api, Badge, Button, Empty, Heading, Loading, Notice } from "./common";
import { useDate, useTimeZone } from "./time-zone";

type Item = {
  id: string;
  campaignName: string;
  campaignType: string;
  role: string;
  subject: string;
  sentAt: string;
  sendCount: number;
  warning: string | null;
  permalink: string | null;
  previewText: string | null;
};
type Job = {
  status: string;
  scanned: number;
  stored: number;
  missing: number;
  error: string | null;
};
type State = { importJob: Job | null; total: number; items: Item[] };
type ImageJob = {
  status: string;
  scanned: number;
  error: string | null;
  cutoff: string;
  leaseUntil: string | null;
};
type ImageState = {
  job: ImageJob | null;
  counts: Record<string, number>;
};

export function Archive() {
  const date = useDate();
  const { timeZone } = useTimeZone();
  const previewDialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<State | null>(null);
  const [imageState, setImageState] = useState<ImageState | null>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Item | null>(null);
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [copyError, setCopyError] = useState("");
  const [unresolvedImages, setUnresolvedImages] = useState(0);
  const [busy, setBusy] = useState(false);
  const [converting, setConverting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const [next, images]: [State, ImageState] = await Promise.all([
          api(`archive?q=${encodeURIComponent(search)}&offset=${offset}`),
          api("archive/images"),
        ]);
        if (alive) {
          setState(next);
          setImageState(images);
        }
      } catch (e) {
        if (alive) setError((e as Error).message);
      } finally {
        if (alive) timer = setTimeout(refresh, 15000);
      }
    }
    void refresh();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [search, offset]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    fetch(`/api/archive/${encodeURIComponent(selected.id)}/preview`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (response.status === 401) window.location.assign("/login");
        if (!response.ok) throw new Error("Could not load this email preview.");
        return Promise.all([
          response.text(),
          Promise.resolve(
            Number(response.headers.get("X-Archive-Images-Unresolved") || 0),
          ),
        ]);
      })
      .then(([html, unresolved]) => {
        if (!controller.signal.aborted) {
          setPreviewHtml(archivePreviewDocument(html));
          setUnresolvedImages(unresolved);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setPreviewError((error as Error).message);
      });
    return () => controller.abort();
  }, [selected]);

  useEffect(() => {
    const dialog = previewDialog.current;
    if (selected && !dialog?.open) dialog?.showModal();
    if (!selected && dialog?.open) dialog.close();
  }, [selected]);

  useEffect(() => {
    if (
      !state?.importJob ||
      !["pending", "running"].includes(state.importJob.status)
    )
      return;
    let alive = true;
    async function work() {
      while (alive) {
        try {
          const job: Job = await api("archive/step", "POST");
          if (!alive) return;
          setState((previous) => previous && { ...previous, importJob: job });
          if (!["pending", "running"].includes(job.status)) return;
          await new Promise((resolve) => setTimeout(resolve, 500));
        } catch {
          // The scheduled worker continues if this browser request times out.
          return;
        }
      }
    }
    void work();
    return () => {
      alive = false;
    };
  }, [state?.importJob?.status]);

  useEffect(() => {
    if (
      !imageState?.job ||
      !["inventory", "copying"].includes(imageState.job.status)
    )
      return;
    let alive = true;
    async function work() {
      let failures = 0;
      while (alive) {
        try {
          const next: ImageState = await api("archive/images/step", "POST");
          if (!alive) return;
          failures = 0;
          setImageState(next);
          if (!next.job || !["inventory", "copying"].includes(next.job.status))
            return;
          const lease = next.job.leaseUntil
            ? new Date(next.job.leaseUntil).getTime() - Date.now()
            : 0;
          await new Promise((resolve) =>
            setTimeout(
              resolve,
              lease > 0 ? Math.min(lease + 1000, 10000) : 500,
            ),
          );
        } catch (e) {
          if (!alive) return;
          failures++;
          if (failures === 3) {
            setError(
              `Image backup stopped after repeated server errors: ${(e as Error).message}`,
            );
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 10000));
        }
      }
    }
    void work();
    return () => {
      alive = false;
    };
  }, [imageState?.job?.status]);

  async function start() {
    setBusy(true);
    setError("");
    try {
      const job: Job = await api("archive/start", "POST");
      setState((previous) => previous && { ...previous, importJob: job });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function startImages() {
    setBusy(true);
    setError("");
    try {
      setImageState(await api("archive/images/start", "POST"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function useInCampaign() {
    if (!selected) return;
    setConverting(true);
    setCopyError("");
    try {
      const campaign = await api(`archive/${selected.id}/campaign`, "POST");
      window.location.assign(`/campaigns/${campaign.id}/design`);
    } catch (cause) {
      setCopyError((cause as Error).message);
      setConverting(false);
    }
  }

  function openPreview(item: Item) {
    setPreviewHtml("");
    setPreviewError("");
    setCopyError("");
    setUnresolvedImages(0);
    setSelected(item);
  }

  const job = state?.importJob;
  return (
    <>
      <Heading title="Email archive" />
      <Notice message={error} />
      {!state ? (
        <Loading />
      ) : (
        <>
          <section className="card archive-controls">
            <div>
              <h2>Archive import</h2>
              <p>
                {job
                  ? `${job.status} · ${job.scanned.toLocaleString()} campaigns scanned · ${job.stored.toLocaleString()} sent emails stored`
                  : "Ready to import sent campaigns. No Constant Contact lists will be copied."}
              </p>
              {job?.missing ? (
                <p>
                  {job.missing.toLocaleString()} emails need content review.
                </p>
              ) : null}
              <Notice message={job?.error || ""} />
              {job?.status === "running" || job?.status === "pending" ? (
                <small>
                  Import continues while this page is open and through the
                  scheduled worker.
                </small>
              ) : null}
            </div>
            {(!job ||
              job.status === "paused" ||
              job.status === "completed") && (
              <Button busy={busy} onClick={() => void start()}>
                {job?.status === "paused"
                  ? "Resume import"
                  : job?.status === "completed"
                    ? "Check for new emails"
                    : "Start import"}
              </Button>
            )}
          </section>
          <section className="card archive-controls">
            <div>
              <h2>Image backup</h2>
              <p>
                {imageState?.job
                  ? `${imageState.job.status} · ${imageState.job.scanned.toLocaleString()} emails scanned · ${(imageState.counts.copied || 0).toLocaleString()} images copied`
                  : "Copy account-hosted images from sent emails into Supabase Storage."}
              </p>
              {imageState?.job ? (
                <small>
                  Sent since{" "}
                  {new Date(imageState.job.cutoff).toLocaleDateString("en-AU", {
                    timeZone,
                  })}{" "}
                  · {(imageState.counts.failed || 0).toLocaleString()} failed ·{" "}
                  {(imageState.counts.excluded || 0).toLocaleString()} shared or
                  external images need review.
                </small>
              ) : null}
              <Notice message={imageState?.job?.error || ""} />
              {imageState?.job &&
              ["inventory", "copying"].includes(imageState.job.status) ? (
                <small>Keep this page open while images are copied.</small>
              ) : null}
            </div>
            {(!imageState?.job ||
              ["paused", "completed"].includes(imageState.job.status)) && (
              <Button busy={busy} onClick={() => void startImages()}>
                {imageState?.job?.status === "paused"
                  ? "Resume image backup"
                  : imageState?.job?.status === "completed"
                    ? "Check for new images"
                    : "Start image backup"}
              </Button>
            )}
          </section>
          <form
            className="archive-search"
            onSubmit={(event) => {
              event.preventDefault();
              setOffset(0);
              setSearch(query);
            }}
          >
            <label htmlFor="archive-query">
              Search campaign name, subject, or text
            </label>
            <div className="button-row">
              <input
                id="archive-query"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                maxLength={100}
              />
              <Button type="submit">Search</Button>
            </div>
          </form>
          <section className="card campaign-list archive-results">
            <div className="campaign-list-toolbar">
              <h2>{state.total.toLocaleString()} archived emails</h2>
            </div>
            {!state.items.length ? (
              <Empty
                title="No archived emails found"
                description={
                  search
                    ? "Try another search."
                    : "Start the import to bring in past sent emails."
                }
              />
            ) : (
              <div className="campaign-list-rows">
                {state.items.map((item) => (
                  <article className="campaign-list-row" key={item.id}>
                    <div className="campaign-list-thumbnail archive-thumbnail">
                      {/* ponytail: 25 lazy previews per page; persist thumbnail images if scrolling becomes slow. */}
                      <iframe
                        src={`/api/archive/${encodeURIComponent(item.id)}/preview`}
                        title={`${item.campaignName} email thumbnail`}
                        sandbox=""
                        loading="lazy"
                        tabIndex={-1}
                        aria-hidden="true"
                      />
                      <button
                        type="button"
                        aria-label={`Preview ${item.campaignName}`}
                        onClick={() => openPreview(item)}
                      />
                    </div>
                    <div className="campaign-list-main">
                      <button
                        className="campaign-list-title archive-list-title"
                        type="button"
                        onClick={() => openPreview(item)}
                      >
                        {item.campaignName}
                      </button>
                      <p>{item.subject || "Subject not set"}</p>
                      <div className="campaign-list-meta">
                        <Badge tone="green">Archived</Badge>
                        <span>Sent {date(item.sentAt)}</span>
                        <span>{item.role}</span>
                      </div>
                    </div>
                    <div className="campaign-list-recipients">
                      <strong>{item.sendCount.toLocaleString()}</strong>
                      <span>recipients</span>
                    </div>
                    <div className="campaign-list-actions">
                      <Button
                        variant="secondary"
                        onClick={() => openPreview(item)}
                      >
                        Preview <Eye size={15} />
                      </Button>
                    </div>
                  </article>
                ))}
              </div>
            )}
            <div className="archive-pagination">
              <Button
                variant="secondary"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - 25))}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                disabled={offset + 25 >= state.total}
                onClick={() => setOffset(offset + 25)}
              >
                Next
              </Button>
            </div>
          </section>
        </>
      )}
      <dialog
        ref={previewDialog}
        className="archive-preview-dialog"
        aria-labelledby="archive-preview-title"
        onCancel={(event) => {
          if (converting) event.preventDefault();
        }}
        onClose={() => setSelected(null)}
      >
        {selected && (
          <>
            <div className="archive-preview-dialog-header">
              <div>
                <Badge tone="green">Archived</Badge>
                <h2 id="archive-preview-title">{selected.campaignName}</h2>
                <p>{selected.subject}</p>
                <small>
                  Sent {date(selected.sentAt)} · {selected.role} ·{" "}
                  {selected.sendCount.toLocaleString()} recipients
                </small>
                <Notice message={copyError} />
              </div>
              <button
                className="icon-button"
                type="button"
                aria-label="Close preview"
                disabled={converting}
                onClick={() => previewDialog.current?.close()}
              >
                <X size={20} />
              </button>
            </div>
            <div className="archive-preview-dialog-body">
              <Notice message={selected.warning || ""} />
              {unresolvedImages ? (
                <Notice
                  message={`${unresolvedImages} images are unavailable in this preview.`}
                />
              ) : null}
              <Notice message={previewError} />
              {!previewHtml && !previewError ? <Loading /> : null}
              {previewHtml ? (
                <iframe
                  key={selected.id}
                  title={`Archived preview: ${selected.campaignName}`}
                  srcDoc={previewHtml}
                  sandbox=""
                  tabIndex={-1}
                />
              ) : null}
              {selected.previewText && (
                <details>
                  <summary>Text version</summary>
                  <pre>{selected.previewText}</pre>
                </details>
              )}
            </div>
            <div className="archive-preview-dialog-actions">
              <Button
                variant="secondary"
                onClick={() => previewDialog.current?.close()}
                disabled={converting}
              >
                Close
              </Button>
              <Button busy={converting} onClick={() => void useInCampaign()}>
                <Copy size={16} /> Copy to new campaign
              </Button>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
