"use client";
import Link from "next/link";
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Check,
  Copy as CopyIcon,
  ImagePlus,
  Loader2,
  Palette,
  Paperclip,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import type { SectionBlock, TemplateContent } from "@templatical/types";
import type { BrandPalette } from "@/lib/ai/config";
import type {
  AiStreamEvent,
  AttachedImageItem,
  ClientAiMessage,
  GeneratedBannerItem,
  SuggestedMetadata,
} from "@/lib/ai/chat";
import type { BannerAspectRatio } from "@/lib/ai/providers";
import { api, Button, Notice } from "./common";
import { templateMediaProvider } from "./template-media";

type AiPublicStatus = {
  configured: boolean;
  chatProvider: string | null;
  chatModel: string | null;
  imageProvider: string | null;
  imageModel: string | null;
  brandPalettes: BrandPalette[];
};

const MAX_ATTACHED_IMAGES = 6;

const STARTER_PROMPTS = [
  "Design a warm supporter newsletter with a custom hero banner, 2 highlights, and a clear CTA button",
  "Create a fundraising appeal email with a compelling story, impact stats, and a donate button",
  "Build an event invitation email with date/time details, a custom banner image, and an RSVP button",
  "Generate a modern hero banner image for this email",
];

function providerLabel(provider: string | null | undefined) {
  if (provider === "openrouter") return "OpenRouter";
  if (provider === "openai") return "OpenAI";
  if (provider === "gemini") return "Gemini";
  return provider || "";
}

function buildHeroImageSection(banner: GeneratedBannerItem): SectionBlock {
  return {
    id: crypto.randomUUID(),
    type: "section",
    columns: "1",
    styles: {
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
    },
    children: [
      [
        {
          id: crypto.randomUUID(),
          type: "image",
          src: banner.url,
          alt: banner.alt,
          width: "full",
          align: "center",
          styles: {
            padding: { top: 0, right: 0, bottom: 0, left: 0 },
          },
        },
      ],
    ],
  };
}

export function AiAssistantDrawer({
  scope,
  open,
  onClose,
  getCurrentContent,
  onApplyContent,
  onApplyMetadata,
}: {
  scope:
    | { kind: "campaign"; id: string }
    | { kind: "template"; id: string }
    | { kind: "journey_email"; id: string };
  open: boolean;
  onClose: () => void;
  getCurrentContent: () => TemplateContent | null;
  onApplyContent: (content: TemplateContent, summary?: string) => void;
  onApplyMetadata?: (metadata: SuggestedMetadata) => Promise<void>;
}) {
  const [status, setStatus] = useState<AiPublicStatus | null>(null);
  const [messages, setMessages] = useState<ClientAiMessage[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [attachedImages, setAttachedImages] = useState<AttachedImageItem[]>([]);
  const [uploadingImages, setUploadingImages] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [streamingStatus, setStreamingStatus] = useState("");
  const [streamingImages, setStreamingImages] = useState<GeneratedBannerItem[]>(
    [],
  );
  const [error, setError] = useState("");
  const [revertingId, setRevertingId] = useState("");
  const [appliedMetaId, setAppliedMetaId] = useState<Record<string, boolean>>(
    {},
  );
  const [copiedUrl, setCopiedUrl] = useState("");
  const [showBannerStudio, setShowBannerStudio] = useState(false);
  const [bannerPrompt, setBannerPrompt] = useState("");
  const [bannerRatio, setBannerRatio] = useState<BannerAspectRatio>("16:9");
  const [generatingBanner, setGeneratingBanner] = useState(false);
  const [selectedPaletteId, setSelectedPaletteId] = useState("");

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const loadedScopeRef = useRef("");

  const queryParam =
    scope.kind === "campaign"
      ? `campaignId=${encodeURIComponent(scope.id)}`
      : scope.kind === "journey_email"
        ? `journeyEmailId=${encodeURIComponent(scope.id)}`
        : `templateId=${encodeURIComponent(scope.id)}`;
  const scopeBodyField =
    scope.kind === "campaign"
      ? { campaignId: scope.id }
      : scope.kind === "journey_email"
        ? { journeyEmailId: scope.id }
        : { templateId: scope.id };

  useEffect(() => {
    if (!open) return;
    const scopeKey = `${scope.kind}:${scope.id}`;
    if (loadedScopeRef.current === scopeKey && status) return;
    loadedScopeRef.current = scopeKey;
    setLoadingHistory(true);
    setError("");
    Promise.all([
      api("ai/status") as Promise<AiPublicStatus>,
      api(`ai/conversations?${queryParam}`) as Promise<{
        messages: ClientAiMessage[];
      }>,
    ])
      .then(([nextStatus, history]) => {
        setStatus(nextStatus);
        setMessages(history.messages);
        if (nextStatus.brandPalettes.length === 1) {
          setSelectedPaletteId(nextStatus.brandPalettes[0]!.id);
        }
      })
      .catch((cause) => setError((cause as Error).message))
      .finally(() => setLoadingHistory(false));
  }, [open, queryParam, scope.id, scope.kind, status]);

  useEffect(() => {
    if (!open) return;
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [open, messages.length, streamingText, streamingImages.length]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  async function uploadImageFiles(files: FileList | File[]) {
    const fileArray = Array.from(files).filter((file) =>
      file.type.startsWith("image/"),
    );
    if (!fileArray.length) {
      setError("Choose a PNG, JPEG, GIF, or WebP image.");
      return;
    }
    const remaining = MAX_ATTACHED_IMAGES - attachedImages.length;
    if (remaining <= 0) {
      setError(
        `You can attach up to ${MAX_ATTACHED_IMAGES} images per message.`,
      );
      return;
    }
    const toUpload = fileArray.slice(0, remaining);
    setUploadingImages(true);
    setError("");
    try {
      const provider = templateMediaProvider();
      if (typeof provider.create !== "function") {
        throw new Error("Image upload is not configured.");
      }
      const uploaded: AttachedImageItem[] = [];
      for (const file of toUpload) {
        const asset = await provider.create({ file });
        uploaded.push({
          url: asset.url,
          filename: file.name || asset.filename,
        });
      }
      setAttachedImages((prev) => {
        const existingUrls = new Set(prev.map((item) => item.url));
        const additions = uploaded.filter(
          (item) => !existingUrls.has(item.url),
        );
        return [...prev, ...additions].slice(0, MAX_ATTACHED_IMAGES);
      });
      if (fileArray.length > remaining) {
        setError(
          `Attached the first ${remaining} image${remaining === 1 ? "" : "s"} (max ${MAX_ATTACHED_IMAGES} per message).`,
        );
      }
    } catch (cause) {
      setError((cause as Error).message || "Image upload failed.");
    } finally {
      setUploadingImages(false);
    }
  }

  function addExistingImageAttachment(item: AttachedImageItem) {
    setAttachedImages((prev) => {
      if (prev.some((existing) => existing.url === item.url)) return prev;
      if (prev.length >= MAX_ATTACHED_IMAGES) {
        setError(
          `You can attach up to ${MAX_ATTACHED_IMAGES} images per message.`,
        );
        return prev;
      }
      return [...prev, item];
    });
  }

  function removeAttachedImage(url: string) {
    setAttachedImages((prev) => prev.filter((item) => item.url !== url));
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const items = Array.from(event.clipboardData?.items ?? []);
    const imageFiles = items
      .filter((item) => item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (imageFiles.length > 0) {
      event.preventDefault();
      void uploadImageFiles(imageFiles);
    }
  }

  function handleDragOver(event: DragEvent<HTMLElement>) {
    if (
      event.dataTransfer?.types &&
      Array.from(event.dataTransfer.types).includes("Files")
    ) {
      event.preventDefault();
      if (!dragActive) setDragActive(true);
    }
  }

  function handleDragLeave(event: DragEvent<HTMLElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
      return;
    }
    setDragActive(false);
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    setDragActive(false);
    if (event.dataTransfer?.files?.length) {
      event.preventDefault();
      void uploadImageFiles(event.dataTransfer.files);
    }
  }

  async function sendMessage(textOverride?: string) {
    const trimmed = (textOverride ?? prompt).trim();
    if (!trimmed || streaming || generatingBanner || uploadingImages) return;
    const currentContent = getCurrentContent();
    if (!currentContent) {
      setError("The email editor is still loading. Try again in a moment.");
      return;
    }

    const attachmentsToSend = [...attachedImages];
    setPrompt("");
    setAttachedImages([]);
    setError("");
    setStreaming(true);
    setStreamingText("");
    setStreamingImages([]);
    setStreamingStatus("Thinking…");

    const optimisticId = `local-${Date.now()}`;
    const optimisticUser: ClientAiMessage = {
      id: optimisticId,
      role: "user",
      text: trimmed,
      attachments: attachmentsToSend,
      generatedImages: [],
      suggestedMetadata: null,
      designApplied: false,
      designSummary: null,
      canRevert: false,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    const controller = new AbortController();
    abortRef.current = controller;
    let receivedTerminalEvent = false;

    try {
      const response = await fetch("/api/ai/chat", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...scopeBodyField,
          message: trimmed,
          currentContent,
          ...(attachmentsToSend.length
            ? { attachedImages: attachmentsToSend }
            : {}),
          ...(selectedPaletteId ? { paletteId: selectedPaletteId } : {}),
        }),
      });

      if (!response.ok) {
        let messageText = "AI request failed.";
        try {
          const data = (await response.json()) as { error?: string };
          if (data.error) messageText = data.error;
        } catch {
          // Ignore non-JSON errors.
        }
        if (response.status === 401) window.location.assign("/login");
        setMessages((prev) => prev.filter((item) => item.id !== optimisticId));
        setPrompt(trimmed);
        if (attachmentsToSend.length) setAttachedImages(attachmentsToSend);
        throw new Error(messageText);
      }

      if (!response.body) {
        throw new Error("The AI stream ended unexpectedly.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const handleEvent = (event: AiStreamEvent) => {
        if (event.type === "status") {
          setStreamingStatus(event.message);
        } else if (event.type === "text") {
          setStreamingText((prev) => prev + event.delta);
        } else if (event.type === "image") {
          setStreamingImages((prev) => [...prev, event.image]);
        } else if (event.type === "design") {
          onApplyContent(event.content, event.summary);
        } else if (event.type === "done") {
          receivedTerminalEvent = true;
          setMessages((prev) => [...prev, event.message]);
          setStreamingText("");
          setStreamingImages([]);
          setStreamingStatus("");
        } else if (event.type === "error") {
          receivedTerminalEvent = true;
          setError(event.error);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let splitIdx: number;
        while ((splitIdx = buffer.indexOf("\n\n")) !== -1) {
          const chunk = buffer.slice(0, splitIdx);
          buffer = buffer.slice(splitIdx + 2);
          for (const line of chunk.split("\n")) {
            const trimmedLine = line.trim();
            if (!trimmedLine.startsWith("data:")) continue;
            try {
              handleEvent(JSON.parse(trimmedLine.slice(5).trim()));
            } catch {
              // Ignore malformed SSE chunk.
            }
          }
        }
      }
      if (!receivedTerminalEvent) {
        setError(
          "The AI response ended before finishing. Try again or try a shorter request.",
        );
      }
    } catch (cause) {
      if ((cause as Error).name !== "AbortError") {
        setError((cause as Error).message || "AI request failed.");
      }
    } finally {
      abortRef.current = null;
      setStreaming(false);
      setStreamingStatus("");
    }
  }

  async function handleGenerateBanner() {
    const trimmed = bannerPrompt.trim();
    if (!trimmed || generatingBanner || streaming || uploadingImages) return;
    setGeneratingBanner(true);
    setError("");
    const refAttachments = attachedImages.slice(0, 4);
    try {
      const res: { banner: GeneratedBannerItem; message: ClientAiMessage } =
        await api("ai/banners", "POST", {
          ...scopeBodyField,
          prompt: trimmed,
          aspectRatio: bannerRatio,
          ...(refAttachments.length
            ? { referenceImageUrls: refAttachments.map((item) => item.url) }
            : {}),
          ...(selectedPaletteId ? { paletteId: selectedPaletteId } : {}),
        });
      setMessages((prev) => [
        ...prev,
        {
          id: `local-banner-${Date.now()}`,
          role: "user",
          text: refAttachments.length
            ? `Refine banner: ${trimmed}`
            : `Generate banner: ${trimmed}`,
          attachments: refAttachments,
          generatedImages: [],
          suggestedMetadata: null,
          designApplied: false,
          designSummary: null,
          canRevert: false,
          createdAt: new Date().toISOString(),
        },
        res.message,
      ]);
      setBannerPrompt("");
      setAttachedImages([]);
      setShowBannerStudio(false);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setGeneratingBanner(false);
    }
  }

  function handleInsertHeroBanner(banner: GeneratedBannerItem) {
    const current = getCurrentContent();
    if (!current) return;
    const next: TemplateContent = {
      ...current,
      blocks: [buildHeroImageSection(banner), ...current.blocks],
    };
    onApplyContent(next, "Inserted AI hero banner");
  }

  async function handleRevert(messageId: string) {
    setRevertingId(messageId);
    setError("");
    try {
      const res: { content: TemplateContent } = await api(
        `ai/messages/${messageId}/revert`,
        "POST",
      );
      onApplyContent(res.content, "Reverted AI edit");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setRevertingId("");
    }
  }

  async function handleClearChat() {
    if (!messages.length) return;
    if (!window.confirm("Clear this AI conversation history?")) return;
    setError("");
    try {
      await api(`ai/conversations?${queryParam}`, "DELETE");
      setMessages([]);
      setAttachedImages([]);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  async function handleApplyMetadata(
    messageId: string,
    metadata: SuggestedMetadata,
  ) {
    if (!onApplyMetadata) return;
    setError("");
    try {
      await onApplyMetadata(metadata);
      setAppliedMetaId((prev) => ({ ...prev, [messageId]: true }));
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendMessage();
    }
  }

  if (!open) return null;

  const palettes = status?.brandPalettes ?? [];
  const activePalette =
    palettes.find((item) => item.id === selectedPaletteId) ?? null;

  return (
    <aside
      className={`ai-drawer ${dragActive ? "ai-drawer-drag" : ""}`}
      aria-label="AI Email Assistant"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        onChange={(event) => {
          const files = event.target.files;
          if (files?.length) void uploadImageFiles(files);
          event.target.value = "";
        }}
      />

      <header className="ai-drawer-header">
        <div className="ai-drawer-title">
          <span className="ai-drawer-icon">
            <Sparkles size={16} />
          </span>
          <div>
            <h2>AI Assistant</h2>
            {status?.configured && (
              <small>
                {providerLabel(status.chatProvider)} · {status.chatModel}
              </small>
            )}
          </div>
        </div>
        <div className="ai-drawer-actions">
          {status?.configured && (
            <>
              <button
                type="button"
                className={`ai-icon-btn ${showBannerStudio ? "active" : ""}`}
                title="Banner generator"
                aria-label="Toggle banner generator"
                onClick={() => setShowBannerStudio((prev) => !prev)}
              >
                <ImagePlus size={16} />
              </button>
              <button
                type="button"
                className="ai-icon-btn"
                title="Clear chat"
                aria-label="Clear chat history"
                disabled={!messages.length || streaming}
                onClick={() => void handleClearChat()}
              >
                <Trash2 size={15} />
              </button>
            </>
          )}
          <button
            type="button"
            className="ai-icon-btn"
            title="Close AI Assistant"
            aria-label="Close AI Assistant"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
      </header>

      {status?.configured && palettes.length > 0 && (
        <div className="ai-palette-bar">
          <Palette size={14} />
          <select
            aria-label="Brand colour palette"
            value={selectedPaletteId}
            onChange={(event) => setSelectedPaletteId(event.target.value)}
          >
            {palettes.length > 1 && (
              <option value="">Auto palette (match prompt)</option>
            )}
            {palettes.map((palette) => (
              <option key={palette.id} value={palette.id}>
                {palette.name}
              </option>
            ))}
          </select>
          {activePalette && (
            <span className="ai-palette-dots" aria-hidden="true">
              {[
                activePalette.primary,
                activePalette.accent,
                activePalette.background,
                activePalette.text,
              ]
                .filter(Boolean)
                .map((hex, idx) => (
                  <span key={idx} style={{ backgroundColor: hex }} />
                ))}
            </span>
          )}
        </div>
      )}

      <div className="ai-drawer-body">
        {loadingHistory ? (
          <div className="ai-drawer-center">
            <Loader2 className="spin" size={20} />
            <span>Loading assistant…</span>
          </div>
        ) : status && !status.configured ? (
          <div className="ai-drawer-unconfigured">
            <Sparkles size={24} />
            <h3>Connect an AI provider</h3>
            <p>
              Ask a workspace admin to add an OpenRouter, OpenAI (ChatGPT), or
              Google Gemini API key to unlock AI email building and banner
              generation.
            </p>
            <Link href="/connections" className="button">
              Open Connections
            </Link>
          </div>
        ) : (
          <>
            {showBannerStudio && (
              <div className="ai-banner-studio">
                <div className="ai-banner-studio-head">
                  <strong>
                    <Wand2 size={14} /> Banner Studio
                  </strong>
                  <small>
                    {providerLabel(status?.imageProvider)} ·{" "}
                    {status?.imageModel}
                  </small>
                </div>
                <div className="ai-banner-ref-bar">
                  <button
                    type="button"
                    className="ai-mini-btn"
                    disabled={
                      uploadingImages ||
                      attachedImages.length >= MAX_ATTACHED_IMAGES
                    }
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Paperclip size={12} />{" "}
                    {uploadingImages ? "Uploading…" : "Add reference image(s)"}
                  </button>
                  {attachedImages.length > 0 && (
                    <small>
                      Using {Math.min(attachedImages.length, 4)} reference image
                      {Math.min(attachedImages.length, 4) === 1 ? "" : "s"}
                    </small>
                  )}
                </div>
                <textarea
                  rows={3}
                  placeholder="Describe the banner image you want (subject, colors, mood, composition)…"
                  value={bannerPrompt}
                  disabled={generatingBanner}
                  onChange={(event) => setBannerPrompt(event.target.value)}
                />
                <div className="ai-banner-studio-controls">
                  <select
                    aria-label="Banner aspect ratio"
                    value={bannerRatio}
                    disabled={generatingBanner}
                    onChange={(event) =>
                      setBannerRatio(event.target.value as BannerAspectRatio)
                    }
                  >
                    <option value="16:9">16:9 Hero banner</option>
                    <option value="21:9">21:9 Slim wide header</option>
                    <option value="4:3">4:3 Feature card</option>
                    <option value="1:1">1:1 Square graphic</option>
                  </select>
                  <Button
                    busy={generatingBanner}
                    disabled={
                      !bannerPrompt.trim() || streaming || uploadingImages
                    }
                    onClick={() => void handleGenerateBanner()}
                  >
                    Generate
                  </Button>
                </div>
              </div>
            )}

            {messages.length === 0 && !streaming && (
              <div className="ai-starter">
                <p>
                  Describe the email or banner you want to create, attach photos
                  to include in the email or inspire a banner, or refine
                  what&apos;s already on the canvas.
                </p>
                <div className="ai-starter-chips">
                  {STARTER_PROMPTS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      className="ai-starter-chip"
                      onClick={() => void sendMessage(chip)}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="ai-messages">
              {messages.map((msg) => (
                <div key={msg.id} className={`ai-msg ai-msg-${msg.role}`}>
                  <div className="ai-msg-bubble">
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="ai-msg-attachments">
                        {msg.attachments.map((att, idx) => (
                          <div
                            key={`${att.url}-${idx}`}
                            className="ai-msg-attachment"
                          >
                            <img
                              src={att.url}
                              alt={att.filename || `Attached image ${idx + 1}`}
                            />
                            {att.filename && <span>{att.filename}</span>}
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="ai-msg-text">{msg.text}</div>

                    {msg.designApplied && (
                      <div className="ai-action-card">
                        <div>
                          <strong>Canvas updated</strong>
                          <span>
                            {msg.designSummary || "Applied email changes"}
                          </span>
                        </div>
                        {msg.canRevert && (
                          <button
                            type="button"
                            className="ai-mini-btn"
                            disabled={revertingId === msg.id || streaming}
                            onClick={() => void handleRevert(msg.id)}
                          >
                            <RotateCcw size={13} />{" "}
                            {revertingId === msg.id ? "Reverting…" : "Revert"}
                          </button>
                        )}
                      </div>
                    )}

                    {msg.suggestedMetadata && onApplyMetadata && (
                      <div className="ai-action-card ai-meta-card">
                        <div>
                          <strong>Suggested inbox details</strong>
                          {msg.suggestedMetadata.subject && (
                            <span>
                              <b>Subject:</b> {msg.suggestedMetadata.subject}
                            </span>
                          )}
                          {msg.suggestedMetadata.preheader && (
                            <span>
                              <b>Preheader:</b>{" "}
                              {msg.suggestedMetadata.preheader}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="ai-mini-btn primary"
                          disabled={appliedMetaId[msg.id]}
                          onClick={() =>
                            void handleApplyMetadata(
                              msg.id,
                              msg.suggestedMetadata!,
                            )
                          }
                        >
                          {appliedMetaId[msg.id] ? (
                            <>
                              <Check size={13} /> Applied
                            </>
                          ) : (
                            "Apply"
                          )}
                        </button>
                      </div>
                    )}

                    {msg.generatedImages.length > 0 && (
                      <div className="ai-banner-list">
                        {msg.generatedImages.map((img) => (
                          <div key={img.url} className="ai-banner-card">
                            <img src={img.url} alt={img.alt} />
                            <div className="ai-banner-card-actions">
                              <button
                                type="button"
                                className="ai-mini-btn primary"
                                onClick={() => handleInsertHeroBanner(img)}
                              >
                                Insert as hero
                              </button>
                              <button
                                type="button"
                                className="ai-mini-btn"
                                onClick={() =>
                                  addExistingImageAttachment({
                                    url: img.url,
                                    filename: img.filename,
                                  })
                                }
                              >
                                Tweak
                              </button>
                              <button
                                type="button"
                                className="ai-mini-btn"
                                title="Copy image URL"
                                onClick={async () => {
                                  await navigator.clipboard
                                    .writeText(img.url)
                                    .catch(() => {});
                                  setCopiedUrl(img.url);
                                  setTimeout(() => setCopiedUrl(""), 2000);
                                }}
                              >
                                {copiedUrl === img.url ? (
                                  <Check size={13} />
                                ) : (
                                  <CopyIcon size={13} />
                                )}
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {streaming && (
                <div className="ai-msg ai-msg-assistant">
                  <div className="ai-msg-bubble">
                    {streamingStatus && (
                      <div className="ai-stream-status">
                        <Loader2 className="spin" size={14} />
                        <span>{streamingStatus}</span>
                      </div>
                    )}
                    {streamingText && (
                      <div className="ai-msg-text">{streamingText}</div>
                    )}
                    {streamingImages.length > 0 && (
                      <div className="ai-banner-list">
                        {streamingImages.map((img) => (
                          <div key={img.url} className="ai-banner-card">
                            <img src={img.url} alt={img.alt} />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
              <div ref={bottomRef} />
            </div>
          </>
        )}
      </div>

      {error && (
        <div className="ai-drawer-error">
          <Notice message={error} />
        </div>
      )}

      {status?.configured && (
        <footer className="ai-drawer-footer">
          {attachedImages.length > 0 && (
            <div className="ai-attachment-strip">
              {attachedImages.map((item, idx) => (
                <div key={item.url} className="ai-ref-chip">
                  <img
                    src={item.url}
                    alt={item.filename || `Image ${idx + 1}`}
                  />
                  <span title={item.filename || `Image ${idx + 1}`}>
                    {item.filename || `Image ${idx + 1}`}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${item.filename || `image ${idx + 1}`}`}
                    onClick={() => removeAttachedImage(item.url)}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="ai-composer">
            <button
              type="button"
              className="button secondary ai-attach-btn"
              title="Upload images to use in the email or as banner references"
              aria-label="Upload images"
              disabled={
                streaming ||
                generatingBanner ||
                uploadingImages ||
                attachedImages.length >= MAX_ATTACHED_IMAGES
              }
              onClick={() => fileInputRef.current?.click()}
            >
              {uploadingImages ? (
                <Loader2 className="spin" size={15} />
              ) : (
                <Paperclip size={15} />
              )}
            </button>
            <textarea
              rows={2}
              placeholder="Ask AI to build an email, place attached photos, or create a banner… (drop or paste images)"
              value={prompt}
              disabled={streaming || generatingBanner}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              onChange={(event) => setPrompt(event.target.value)}
            />
            {streaming ? (
              <button
                type="button"
                className="button ghost ai-send-btn"
                title="Stop generating"
                aria-label="Stop generating"
                onClick={() => abortRef.current?.abort()}
              >
                <Square size={15} />
              </button>
            ) : (
              <button
                type="button"
                className="button ai-send-btn"
                title="Send message"
                aria-label="Send message"
                disabled={!prompt.trim() || generatingBanner || uploadingImages}
                onClick={() => void sendMessage()}
              >
                <Send size={15} />
              </button>
            )}
          </div>
          <small className="ai-privacy-note">
            Attach up to {MAX_ATTACHED_IMAGES} images (saved to Media Library) ·
            Never sends subscriber data.
          </small>
        </footer>
      )}
    </aside>
  );
}
