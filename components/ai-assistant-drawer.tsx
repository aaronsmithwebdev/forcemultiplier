"use client";
import Link from "next/link";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import {
  Check,
  Copy as CopyIcon,
  ImagePlus,
  Loader2,
  Palette,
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
  ClientAiMessage,
  GeneratedBannerItem,
  SuggestedMetadata,
} from "@/lib/ai/chat";
import type { BannerAspectRatio } from "@/lib/ai/providers";
import { api, Button, Notice } from "./common";

type AiPublicStatus = {
  configured: boolean;
  chatProvider: string | null;
  chatModel: string | null;
  imageProvider: string | null;
  imageModel: string | null;
  brandPalettes: BrandPalette[];
};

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
  scope: { kind: "campaign"; id: string } | { kind: "template"; id: string };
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
  const [referenceBanner, setReferenceBanner] =
    useState<GeneratedBannerItem | null>(null);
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
  const loadedScopeRef = useRef("");

  const queryParam =
    scope.kind === "campaign"
      ? `campaignId=${encodeURIComponent(scope.id)}`
      : `templateId=${encodeURIComponent(scope.id)}`;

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

  async function sendMessage(textOverride?: string) {
    const trimmed = (textOverride ?? prompt).trim();
    if (!trimmed || streaming || generatingBanner) return;
    const currentContent = getCurrentContent();
    if (!currentContent) {
      setError("The email editor is still loading. Try again in a moment.");
      return;
    }

    const attachedRef = referenceBanner;
    setPrompt("");
    setReferenceBanner(null);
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
          ...(scope.kind === "campaign"
            ? { campaignId: scope.id }
            : { templateId: scope.id }),
          message: trimmed,
          currentContent,
          ...(attachedRef ? { referenceImageUrl: attachedRef.url } : {}),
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
        if (attachedRef) setReferenceBanner(attachedRef);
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
    if (!trimmed || generatingBanner || streaming) return;
    setGeneratingBanner(true);
    setError("");
    try {
      const res: { banner: GeneratedBannerItem; message: ClientAiMessage } =
        await api("ai/banners", "POST", {
          ...(scope.kind === "campaign"
            ? { campaignId: scope.id }
            : { templateId: scope.id }),
          prompt: trimmed,
          aspectRatio: bannerRatio,
          ...(referenceBanner
            ? { referenceImageUrl: referenceBanner.url }
            : {}),
          ...(selectedPaletteId ? { paletteId: selectedPaletteId } : {}),
        });
      setMessages((prev) => [
        ...prev,
        {
          id: `local-banner-${Date.now()}`,
          role: "user",
          text: referenceBanner
            ? `Refine banner: ${trimmed}`
            : `Generate banner: ${trimmed}`,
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
      setReferenceBanner(null);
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
      setReferenceBanner(null);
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
    <aside className="ai-drawer" aria-label="AI Email Assistant">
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
                {referenceBanner && (
                  <div className="ai-ref-chip">
                    <img src={referenceBanner.url} alt="" />
                    <span>Iterating on previous banner</span>
                    <button
                      type="button"
                      aria-label="Remove reference banner"
                      onClick={() => setReferenceBanner(null)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                )}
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
                    disabled={!bannerPrompt.trim() || streaming}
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
                  Describe the email or banner you want to create, or ask me to
                  refine what&apos;s already on the canvas.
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
                                onClick={() => setReferenceBanner(img)}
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
          {referenceBanner && (
            <div className="ai-ref-chip">
              <img src={referenceBanner.url} alt="" />
              <span>Tweaking banner image</span>
              <button
                type="button"
                aria-label="Clear reference banner"
                onClick={() => setReferenceBanner(null)}
              >
                <X size={13} />
              </button>
            </div>
          )}
          <div className="ai-composer">
            <textarea
              rows={2}
              placeholder="Ask AI to build an email, edit a section, or create a banner…"
              value={prompt}
              disabled={streaming || generatingBanner}
              onKeyDown={handleKeyDown}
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
                disabled={!prompt.trim() || generatingBanner}
                onClick={() => void sendMessage()}
              >
                <Send size={15} />
              </button>
            )}
          </div>
          <small className="ai-privacy-note">
            Only your email layout and prompts are sent to AI — never subscriber
            or donor data.
          </small>
        </footer>
      )}
    </aside>
  );
}
