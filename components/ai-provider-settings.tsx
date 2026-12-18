"use client";
import { useCallback, useEffect, useState } from "react";
import {
  Check,
  ExternalLink,
  KeyRound,
  Palette,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api, Badge, Button, Loading, Notice } from "./common";
import { useDate } from "./time-zone";
import type { AiProvider, BrandPalette } from "@/lib/ai/config";

type ModelOption = { id: string; label: string };

type ProviderRow = {
  provider: AiProvider;
  label: string;
  shortCode: string;
  keyPlaceholder: string;
  docsUrl: string;
  configured: boolean;
  chatModel: string;
  imageModel: string;
  chatModels: ModelOption[];
  imageModels: ModelOption[];
  checkedAt: string | null;
  error: string | null;
  updatedAt: string | null;
};

type LiveModelsEntry = {
  chatModels: ModelOption[];
  imageModels: ModelOption[];
  source: "live" | "fallback";
  error?: string;
};

type UsageBucket = {
  messages: number;
  images: number;
  inputTokens: number;
  outputTokens: number;
};

type AiAdminState = {
  configured: boolean;
  chatProvider: AiProvider | null;
  imageProvider: AiProvider | null;
  dailyLimit: number;
  imageDailyLimit: number;
  brandPalettes: BrandPalette[];
  brandVoice: string;
  providers: ProviderRow[];
  usage: {
    last24Hours: UsageBucket;
    last30Days: UsageBucket;
  };
};

type ProviderDraft = {
  apiKey: string;
  chatModel: string;
  imageModel: string;
};

const CUSTOM_OPTION = "__custom__";

function isPreset(options: ModelOption[], value: string) {
  return options.some((opt) => opt.id === value);
}

function filterModels(
  options: ModelOption[],
  query: string,
  currentValue: string,
) {
  const q = query.trim().toLowerCase();
  if (!q) return options;
  const matched = options.filter(
    (opt) =>
      opt.id.toLowerCase().includes(q) || opt.label.toLowerCase().includes(q),
  );
  if (
    currentValue &&
    !matched.some((opt) => opt.id === currentValue) &&
    options.some((opt) => opt.id === currentValue)
  ) {
    const currentOpt = options.find((opt) => opt.id === currentValue);
    if (currentOpt) return [currentOpt, ...matched];
  }
  return matched;
}

export function AiProviderSettings() {
  const date = useDate();
  const [state, setState] = useState<AiAdminState | null>(null);
  const [activeTab, setActiveTab] = useState<AiProvider>("openrouter");
  const [drafts, setDrafts] = useState<Record<AiProvider, ProviderDraft>>({
    openrouter: { apiKey: "", chatModel: "", imageModel: "" },
    openai: { apiKey: "", chatModel: "", imageModel: "" },
    gemini: { apiKey: "", chatModel: "", imageModel: "" },
  });
  const [liveModels, setLiveModels] = useState<
    Partial<Record<AiProvider, LiveModelsEntry>>
  >({});
  const [loadingModelsFor, setLoadingModelsFor] = useState<AiProvider | "">("");
  const [chatModelSearch, setChatModelSearch] = useState("");
  const [imageModelSearch, setImageModelSearch] = useState("");
  const [chatProvider, setChatProvider] = useState<AiProvider | "">("");
  const [imageProvider, setImageProvider] = useState<AiProvider | "">("");
  const [dailyLimit, setDailyLimit] = useState("100");
  const [imageDailyLimit, setImageDailyLimit] = useState("25");
  const [brandPalettes, setBrandPalettes] = useState<BrandPalette[]>([]);
  const [brandVoice, setBrandVoice] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  function hydrate(next: AiAdminState, selectConfiguredTab = false) {
    setState(next);
    setChatProvider(next.chatProvider ?? "");
    setImageProvider(next.imageProvider ?? "");
    setDailyLimit(String(next.dailyLimit));
    setImageDailyLimit(String(next.imageDailyLimit));
    setBrandPalettes(next.brandPalettes ?? []);
    setBrandVoice(next.brandVoice ?? "");
    setDrafts((prev) => {
      const updated = { ...prev };
      for (const p of next.providers) {
        updated[p.provider] = {
          apiKey: "",
          chatModel: p.chatModel,
          imageModel: p.imageModel,
        };
      }
      return updated;
    });
    if (selectConfiguredTab && next.chatProvider) {
      setActiveTab(next.chatProvider);
    }
  }

  const fetchLiveModels = useCallback(async (provider: AiProvider) => {
    setLoadingModelsFor(provider);
    try {
      const data: LiveModelsEntry = await api(
        `ai/config/providers/${provider}/models`,
      );
      setLiveModels((prev) => ({ ...prev, [provider]: data }));
    } catch (cause) {
      setLiveModels((prev) => ({
        ...prev,
        [provider]: {
          chatModels: prev[provider]?.chatModels ?? [],
          imageModels: prev[provider]?.imageModels ?? [],
          source: "fallback",
          error: (cause as Error).message,
        },
      }));
    } finally {
      setLoadingModelsFor((curr) => (curr === provider ? "" : curr));
    }
  }, []);

  useEffect(() => {
    api("ai/config")
      .then((next: AiAdminState) => hydrate(next, true))
      .catch((cause) => setError((cause as Error).message));
  }, []);

  const currentProvider = state?.providers.find(
    (p) => p.provider === activeTab,
  );
  const currentDraft = drafts[activeTab];
  const currentLive = liveModels[activeTab];
  const configuredProviders =
    state?.providers.filter((p) => p.configured) ?? [];

  useEffect(() => {
    if (!currentProvider) return;
    if (liveModels[activeTab]) return;
    if (activeTab === "openrouter" || currentProvider.configured) {
      void fetchLiveModels(activeTab);
    }
  }, [activeTab, currentProvider, fetchLiveModels, liveModels]);

  const allChatModels = currentLive?.chatModels.length
    ? currentLive.chatModels
    : (currentProvider?.chatModels ?? []);
  const allImageModels = currentLive?.imageModels.length
    ? currentLive.imageModels
    : (currentProvider?.imageModels ?? []);
  const filteredChatModels = filterModels(
    allChatModels,
    chatModelSearch,
    currentDraft.chatModel,
  );
  const filteredImageModels = filterModels(
    allImageModels,
    imageModelSearch,
    currentDraft.imageModel,
  );
  const chatModelMissingFromLive =
    currentLive?.source === "live" &&
    Boolean(currentDraft.chatModel) &&
    !isPreset(allChatModels, currentDraft.chatModel);
  const imageModelMissingFromLive =
    currentLive?.source === "live" &&
    Boolean(currentDraft.imageModel) &&
    !isPreset(allImageModels, currentDraft.imageModel);

  async function saveProvider(provider: AiProvider) {
    const draft = drafts[provider];
    setBusy(`save:${provider}`);
    setError("");
    setMessage("");
    try {
      const next: AiAdminState = await api(
        `ai/config/providers/${provider}`,
        "PUT",
        {
          ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
          chatModel: draft.chatModel.trim(),
          imageModel: draft.imageModel.trim(),
        },
      );
      hydrate(next);
      setMessage(
        `${next.providers.find((p) => p.provider === provider)?.label} settings saved.`,
      );
      void fetchLiveModels(provider);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function testProvider(provider: AiProvider) {
    setBusy(`test:${provider}`);
    setError("");
    setMessage("");
    try {
      const res: { ok: boolean; reply: string; state: AiAdminState } =
        await api(`ai/config/providers/${provider}/test`, "POST");
      hydrate(res.state);
      setMessage(
        `Connection verified for ${res.state.providers.find((p) => p.provider === provider)?.label}.`,
      );
    } catch (cause) {
      setError((cause as Error).message);
      api("ai/config")
        .then((next: AiAdminState) => hydrate(next))
        .catch(() => {});
    } finally {
      setBusy("");
    }
  }

  async function removeProvider(provider: AiProvider) {
    const label =
      state?.providers.find((p) => p.provider === provider)?.label ?? provider;
    if (!window.confirm(`Remove the saved ${label} API key?`)) return;
    setBusy(`remove:${provider}`);
    setError("");
    setMessage("");
    try {
      const next: AiAdminState = await api(
        `ai/config/providers/${provider}`,
        "DELETE",
      );
      hydrate(next);
      setMessage(`${label} API key removed.`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }

  function addPalette() {
    setBrandPalettes((prev) => [
      ...prev,
      {
        id: `palette-${Date.now().toString(36)}`,
        name: prev.length === 0 ? "Mito Foundation" : "",
        primary: "#256248",
        accent: "#d4a36a",
        background: "#f6f7f4",
        text: "#1d3029",
        notes: "",
      },
    ]);
  }

  function updatePalette(index: number, patch: Partial<BrandPalette>) {
    setBrandPalettes((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  }

  function removePalette(index: number) {
    setBrandPalettes((prev) => prev.filter((_, i) => i !== index));
  }

  async function saveWorkspaceOptions() {
    const cleanedPalettes = brandPalettes
      .map((item) => ({
        ...item,
        name: item.name.trim(),
        notes: item.notes?.trim() || undefined,
      }))
      .filter((item) => item.name.length > 0);
    if (brandPalettes.some((item) => !item.name.trim())) {
      setError(
        "Give every brand palette a name before saving (or remove empty ones).",
      );
      return;
    }
    setBusy("options");
    setError("");
    setMessage("");
    try {
      const next: AiAdminState = await api("ai/config/settings", "PUT", {
        chatProvider: chatProvider || null,
        imageProvider: imageProvider || null,
        dailyLimit: Number(dailyLimit),
        imageDailyLimit: Number(imageDailyLimit),
        brandPalettes: cleanedPalettes,
        brandVoice,
      });
      hydrate(next);
      setMessage("AI workspace preferences and brand palettes saved.");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }

  const showProviderError =
    Boolean(currentProvider?.error) && currentProvider?.error !== error;

  return (
    <section className="card connection-card ai-connection-card">
      <div className="connection-card-top">
        <span className="provider-logo ai-provider-logo">
          <Sparkles size={18} />
        </span>
        <Badge tone={state?.configured ? "green" : ""}>
          {state?.configured ? "Configured" : "Not configured"}
        </Badge>
      </div>
      <h2>AI Email &amp; Banner Builder</h2>
      <p className="ai-card-subtitle">
        Connect an OpenRouter, OpenAI (ChatGPT), or Google Gemini API key so
        team members can chat to design emails and generate banner images. Keys
        are encrypted at rest and never exposed to the browser.
      </p>
      <Notice message={error} />
      <Notice message={message} success />

      {!state ? (
        !error && <Loading />
      ) : (
        <div className="ai-settings-layout">
          <div className="ai-provider-panel">
            <div
              className="ai-provider-tabs"
              role="tablist"
              aria-label="AI providers"
            >
              {state.providers.map((p) => (
                <button
                  key={p.provider}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === p.provider}
                  className={`ai-provider-tab ${activeTab === p.provider ? "active" : ""}`}
                  onClick={() => {
                    setActiveTab(p.provider);
                    setChatModelSearch("");
                    setImageModelSearch("");
                    setError("");
                    setMessage("");
                  }}
                >
                  <span>{p.label}</span>
                  {p.configured && (
                    <span className="ai-tab-dot" title="API key saved">
                      <Check size={12} />
                    </span>
                  )}
                </button>
              ))}
            </div>

            {currentProvider && (
              <div className="ai-provider-form">
                <div className="ai-provider-form-head">
                  <strong>{currentProvider.label}</strong>
                  <div className="ai-provider-head-actions">
                    {(activeTab === "openrouter" ||
                      currentProvider.configured) && (
                      <button
                        type="button"
                        className="ai-mini-btn"
                        disabled={loadingModelsFor === activeTab}
                        onClick={() => void fetchLiveModels(activeTab)}
                      >
                        <RefreshCw
                          size={12}
                          className={
                            loadingModelsFor === activeTab ? "spin" : ""
                          }
                        />{" "}
                        {loadingModelsFor === activeTab
                          ? "Loading models…"
                          : "Refresh models"}
                      </button>
                    )}
                    <a
                      href={currentProvider.docsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ai-external-link"
                    >
                      Get API key <ExternalLink size={13} />
                    </a>
                  </div>
                </div>

                {showProviderError && (
                  <Notice message={currentProvider.error!} />
                )}
                {currentLive?.error && (
                  <p className="ai-model-hint">
                    Could not refresh live model list ({currentLive.error}).
                    Showing fallback presets or enter any model ID manually.
                  </p>
                )}

                <label>
                  API key{" "}
                  {currentProvider.configured && (
                    <small>
                      (Saved — leave blank to keep current key, or paste a new
                      one to rotate)
                    </small>
                  )}
                  <input
                    type="password"
                    autoComplete="off"
                    placeholder={
                      currentProvider.configured
                        ? "••••••••••••••••••••"
                        : currentProvider.keyPlaceholder
                    }
                    value={currentDraft.apiKey}
                    onChange={(event) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [activeTab]: {
                          ...prev[activeTab],
                          apiKey: event.target.value,
                        },
                      }))
                    }
                  />
                </label>

                <div className="ai-model-grid">
                  <label>
                    Chat &amp; email design model{" "}
                    <small>
                      (
                      {currentLive?.source === "live"
                        ? `${allChatModels.length} live`
                        : "presets"}
                      )
                    </small>
                    {allChatModels.length > 10 && (
                      <input
                        className="ai-model-search"
                        type="search"
                        placeholder="Filter chat models (e.g. claude, gpt, gemini)…"
                        value={chatModelSearch}
                        onChange={(event) =>
                          setChatModelSearch(event.target.value)
                        }
                      />
                    )}
                    <select
                      value={
                        isPreset(allChatModels, currentDraft.chatModel)
                          ? currentDraft.chatModel
                          : CUSTOM_OPTION
                      }
                      onChange={(event) => {
                        const val = event.target.value;
                        setDrafts((prev) => ({
                          ...prev,
                          [activeTab]: {
                            ...prev[activeTab],
                            chatModel:
                              val === CUSTOM_OPTION
                                ? prev[activeTab].chatModel
                                : val,
                          },
                        }));
                      }}
                    >
                      {!isPreset(allChatModels, currentDraft.chatModel) && (
                        <option value={CUSTOM_OPTION}>
                          {currentDraft.chatModel
                            ? `Custom: ${currentDraft.chatModel}`
                            : "Custom model ID…"}
                        </option>
                      )}
                      {filteredChatModels.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <input
                      className="ai-custom-model-input"
                      aria-label="Chat model ID"
                      placeholder="Model ID"
                      value={currentDraft.chatModel}
                      onChange={(event) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [activeTab]: {
                            ...prev[activeTab],
                            chatModel: event.target.value,
                          },
                        }))
                      }
                    />
                    {chatModelMissingFromLive && (
                      <small className="ai-model-warning">
                        Not found in live models — select an available model
                        above and click Save changes.
                      </small>
                    )}
                  </label>

                  <label>
                    Banner image model{" "}
                    <small>
                      (
                      {currentLive?.source === "live"
                        ? `${allImageModels.length} live`
                        : "presets"}
                      )
                    </small>
                    {allImageModels.length > 10 && (
                      <input
                        className="ai-model-search"
                        type="search"
                        placeholder="Filter image models…"
                        value={imageModelSearch}
                        onChange={(event) =>
                          setImageModelSearch(event.target.value)
                        }
                      />
                    )}
                    <select
                      value={
                        isPreset(allImageModels, currentDraft.imageModel)
                          ? currentDraft.imageModel
                          : CUSTOM_OPTION
                      }
                      onChange={(event) => {
                        const val = event.target.value;
                        setDrafts((prev) => ({
                          ...prev,
                          [activeTab]: {
                            ...prev[activeTab],
                            imageModel:
                              val === CUSTOM_OPTION
                                ? prev[activeTab].imageModel
                                : val,
                          },
                        }));
                      }}
                    >
                      {!isPreset(allImageModels, currentDraft.imageModel) && (
                        <option value={CUSTOM_OPTION}>
                          {currentDraft.imageModel
                            ? `Custom: ${currentDraft.imageModel}`
                            : "Custom model ID…"}
                        </option>
                      )}
                      {filteredImageModels.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <input
                      className="ai-custom-model-input"
                      aria-label="Image model ID"
                      placeholder="Image model ID"
                      value={currentDraft.imageModel}
                      onChange={(event) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [activeTab]: {
                            ...prev[activeTab],
                            imageModel: event.target.value,
                          },
                        }))
                      }
                    />
                    {imageModelMissingFromLive && (
                      <small className="ai-model-warning">
                        Not found in live image models — select an available
                        model above and click Save changes.
                      </small>
                    )}
                  </label>
                </div>

                {currentProvider.checkedAt && (
                  <p className="ai-provider-meta">
                    Last tested {date(currentProvider.checkedAt)}
                  </p>
                )}

                <div className="button-row">
                  <Button
                    busy={busy === `save:${activeTab}`}
                    disabled={
                      !currentDraft.chatModel.trim() ||
                      !currentDraft.imageModel.trim() ||
                      (!currentProvider.configured &&
                        !currentDraft.apiKey.trim())
                    }
                    onClick={() => void saveProvider(activeTab)}
                  >
                    <KeyRound size={15} />{" "}
                    {currentProvider.configured
                      ? "Save changes"
                      : "Save API key"}
                  </Button>
                  {currentProvider.configured && (
                    <>
                      <Button
                        variant="secondary"
                        busy={busy === `test:${activeTab}`}
                        onClick={() => void testProvider(activeTab)}
                      >
                        <RefreshCw size={15} /> Test connection
                      </Button>
                      <Button
                        variant="ghost"
                        busy={busy === `remove:${activeTab}`}
                        onClick={() => void removeProvider(activeTab)}
                      >
                        <Trash2 size={15} /> Remove
                      </Button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="ai-workspace-panel">
            <h3>
              <Palette size={16} /> Active providers, brand kit &amp; limits
            </h3>

            <div className="ai-model-grid">
              <label>
                Active chat provider
                <select
                  value={chatProvider}
                  disabled={!configuredProviders.length}
                  onChange={(event) =>
                    setChatProvider(event.target.value as AiProvider | "")
                  }
                >
                  {!configuredProviders.length ? (
                    <option value="">Save a provider key first</option>
                  ) : (
                    configuredProviders.map((p) => (
                      <option key={p.provider} value={p.provider}>
                        {p.label} ({p.chatModel})
                      </option>
                    ))
                  )}
                </select>
              </label>

              <label>
                Active banner image provider
                <select
                  value={imageProvider}
                  disabled={!configuredProviders.length}
                  onChange={(event) =>
                    setImageProvider(event.target.value as AiProvider | "")
                  }
                >
                  {!configuredProviders.length ? (
                    <option value="">Save a provider key first</option>
                  ) : (
                    configuredProviders.map((p) => (
                      <option key={p.provider} value={p.provider}>
                        {p.label} ({p.imageModel})
                      </option>
                    ))
                  )}
                </select>
              </label>
            </div>

            <div className="ai-model-grid">
              <label>
                Daily chat message limit <small>(0 = unlimited)</small>
                <input
                  type="number"
                  min={0}
                  max={5000}
                  value={dailyLimit}
                  onChange={(event) => setDailyLimit(event.target.value)}
                />
              </label>
              <label>
                Daily banner image limit <small>(0 = unlimited)</small>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  value={imageDailyLimit}
                  onChange={(event) => setImageDailyLimit(event.target.value)}
                />
              </label>
            </div>

            <div className="ai-brand-colors">
              <div className="ai-palettes-head">
                <span className="ai-brand-colors-label">
                  Brand colour palettes{" "}
                  <small>
                    (add separate palettes for different brands or events —
                    selectable in the AI chat)
                  </small>
                </span>
                <button
                  type="button"
                  className="ai-mini-btn"
                  disabled={brandPalettes.length >= 12}
                  onClick={addPalette}
                >
                  <Plus size={13} /> Add palette
                </button>
              </div>

              {brandPalettes.length === 0 ? (
                <p className="ai-palettes-empty">
                  No palettes configured yet. Add one for each brand (for
                  example, <strong>Mito Foundation</strong> and{" "}
                  <strong>The Bloody Long Walk</strong>).
                </p>
              ) : (
                <div className="ai-palette-list">
                  {brandPalettes.map((palette, index) => (
                    <div key={palette.id} className="ai-palette-card">
                      <div className="ai-palette-card-head">
                        <input
                          type="text"
                          maxLength={80}
                          aria-label={`Palette ${index + 1} name`}
                          placeholder="e.g. Bloody Long Walk or Mito Foundation"
                          value={palette.name}
                          onChange={(event) =>
                            updatePalette(index, { name: event.target.value })
                          }
                        />
                        <button
                          type="button"
                          className="ai-icon-btn"
                          title="Remove palette"
                          aria-label={`Remove ${palette.name || `palette ${index + 1}`}`}
                          onClick={() => removePalette(index)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                      <div className="ai-color-row">
                        {(
                          [
                            ["primary", "Primary", "#256248"],
                            ["accent", "Accent", "#d4a36a"],
                            ["background", "Background", "#f6f7f4"],
                            ["text", "Body text", "#1d3029"],
                          ] as const
                        ).map(([key, label, fallback]) => (
                          <label key={key} className="ai-color-swatch">
                            <span>{label}</span>
                            <div className="ai-color-inputs">
                              <input
                                type="color"
                                aria-label={`${palette.name || `Palette ${index + 1}`} ${label} color picker`}
                                value={palette[key] || fallback}
                                onChange={(event) =>
                                  updatePalette(index, {
                                    [key]: event.target.value,
                                  })
                                }
                              />
                              <input
                                type="text"
                                maxLength={7}
                                placeholder={fallback}
                                value={palette[key] || ""}
                                onChange={(event) =>
                                  updatePalette(index, {
                                    [key]: event.target.value,
                                  })
                                }
                              />
                            </div>
                          </label>
                        ))}
                      </div>
                      <input
                        className="ai-palette-notes"
                        type="text"
                        maxLength={400}
                        aria-label={`${palette.name || `Palette ${index + 1}`} style notes`}
                        placeholder="Optional style or tone note for this palette (e.g. Bold, energetic event feel)"
                        value={palette.notes || ""}
                        onChange={(event) =>
                          updatePalette(index, { notes: event.target.value })
                        }
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <label>
              Brand voice &amp; email guidelines <small>(optional)</small>
              <textarea
                rows={3}
                maxLength={2000}
                placeholder="e.g. Warm, empathetic, Australian English spelling. Keep paragraphs under 3 lines and always lead with community impact."
                value={brandVoice}
                onChange={(event) => setBrandVoice(event.target.value)}
              />
            </label>

            <div className="ai-usage-strip">
              <div>
                <strong>Last 24 hours:</strong>{" "}
                {state.usage.last24Hours.messages} chats ·{" "}
                {state.usage.last24Hours.images} banners
              </div>
              <div>
                <strong>Last 30 days:</strong> {state.usage.last30Days.messages}{" "}
                chats · {state.usage.last30Days.images} banners ·{" "}
                {(
                  state.usage.last30Days.inputTokens +
                  state.usage.last30Days.outputTokens
                ).toLocaleString()}{" "}
                tokens
              </div>
            </div>

            <div className="button-row">
              <Button
                busy={busy === "options"}
                onClick={() => void saveWorkspaceOptions()}
              >
                Save AI preferences
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
