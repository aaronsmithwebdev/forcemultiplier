import { Prisma } from "@prisma/client";
import { db } from "../db";
import { AppError } from "../errors";
import { decrypt, encrypt } from "../security";

export const AI_PROVIDERS = ["openrouter", "openai", "gemini"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export function isAiProvider(value: unknown): value is AiProvider {
  return (
    typeof value === "string" &&
    (AI_PROVIDERS as readonly string[]).includes(value)
  );
}

export type BrandColors = {
  primary?: string;
  accent?: string;
  background?: string;
  surface?: string;
  text?: string;
};

export type BrandPalette = BrandColors & {
  id: string;
  name: string;
  notes?: string;
};

export const AI_PROVIDER_CATALOG: Record<
  AiProvider,
  {
    label: string;
    shortCode: string;
    keyPlaceholder: string;
    docsUrl: string;
    defaultChatModel: string;
    chatModels: readonly { id: string; label: string }[];
    defaultImageModel: string;
    imageModels: readonly { id: string; label: string }[];
  }
> = {
  openrouter: {
    label: "OpenRouter",
    shortCode: "OR",
    keyPlaceholder: "sk-or-v1-...",
    docsUrl: "https://openrouter.ai/keys",
    defaultChatModel: "openrouter/auto",
    chatModels: [
      { id: "openrouter/auto", label: "OpenRouter Auto (Recommended)" },
      { id: "anthropic/claude-sonnet-4.5", label: "Claude Sonnet 4.5" },
      { id: "openai/gpt-4.1", label: "OpenAI GPT-4.1" },
      { id: "google/gemini-2.5-pro", label: "Google Gemini 2.5 Pro" },
      {
        id: "google/gemini-2.5-flash",
        label: "Google Gemini 2.5 Flash (Fast)",
      },
    ],
    defaultImageModel: "google/gemini-2.5-flash-image",
    imageModels: [
      {
        id: "google/gemini-2.5-flash-image",
        label: "Gemini 2.5 Flash Image (Recommended)",
      },
      { id: "openai/gpt-image-1", label: "OpenAI GPT Image 1" },
      { id: "black-forest-labs/flux.2-pro", label: "FLUX.2 Pro" },
    ],
  },
  openai: {
    label: "OpenAI (ChatGPT)",
    shortCode: "OA",
    keyPlaceholder: "sk-proj-...",
    docsUrl: "https://platform.openai.com/api-keys",
    defaultChatModel: "gpt-4.1",
    chatModels: [
      { id: "gpt-4.1", label: "GPT-4.1 (Recommended)" },
      { id: "gpt-4.1-mini", label: "GPT-4.1 Mini (Fast)" },
      { id: "gpt-5.4", label: "GPT-5.4" },
      { id: "gpt-5.4-mini", label: "GPT-5.4 Mini" },
    ],
    defaultImageModel: "gpt-image-1",
    imageModels: [
      { id: "gpt-image-1", label: "GPT Image 1 (Recommended)" },
      { id: "gpt-image-1.5", label: "GPT Image 1.5" },
      { id: "dall-e-3", label: "DALL-E 3" },
    ],
  },
  gemini: {
    label: "Google Gemini",
    shortCode: "GM",
    keyPlaceholder: "AIza...",
    docsUrl: "https://aistudio.google.com/apikey",
    defaultChatModel: "gemini-2.5-pro",
    chatModels: [
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro (Recommended)" },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (Fast)" },
    ],
    defaultImageModel: "gemini-2.5-flash-image",
    imageModels: [
      {
        id: "gemini-2.5-flash-image",
        label: "Gemini 2.5 Flash Image / Nano Banana (Recommended)",
      },
      { id: "imagen-3.0-generate-002", label: "Imagen 3" },
    ],
  },
};

const SETTINGS_ID = "workspace";

async function workspaceRow() {
  return db.workspaceSettings.upsert({
    where: { id: SETTINGS_ID },
    create: { id: SETTINGS_ID },
    update: {},
  });
}

function normalizeBrandColors(value: unknown): BrandColors {
  if (!value || typeof value !== "object") return {};
  const source = value as Record<string, unknown>;
  const out: BrandColors = {};
  for (const key of [
    "primary",
    "accent",
    "background",
    "surface",
    "text",
  ] as const) {
    const raw = source[key];
    if (typeof raw === "string" && /^#[0-9a-f]{6}$/i.test(raw.trim())) {
      out[key] = raw.trim().toLowerCase();
    }
  }
  return out;
}

export function normalizeBrandPalettes(value: unknown): BrandPalette[] {
  if (Array.isArray(value)) {
    const seen = new Set<string>();
    const result: BrandPalette[] = [];
    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const name =
        typeof obj.name === "string" ? obj.name.trim().slice(0, 80) : "";
      if (!name) continue;
      const rawId =
        typeof obj.id === "string" && /^[a-z0-9_-]{1,64}$/i.test(obj.id.trim())
          ? obj.id.trim()
          : name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-|-$/g, "")
              .slice(0, 40) || `palette-${result.length + 1}`;
      let id = rawId;
      let suffix = 2;
      while (seen.has(id)) {
        id = `${rawId}-${suffix++}`;
      }
      seen.add(id);
      const colors = normalizeBrandColors(obj);
      const notes =
        typeof obj.notes === "string" && obj.notes.trim()
          ? obj.notes.trim().slice(0, 400)
          : undefined;
      result.push({
        id,
        name,
        ...colors,
        ...(notes ? { notes } : {}),
      });
      if (result.length >= 12) break;
    }
    return result;
  }
  // Backward compatibility: migrate legacy single BrandColors object transparently.
  const legacy = normalizeBrandColors(value);
  if (Object.keys(legacy).length > 0) {
    return [{ id: "default", name: "Default brand", ...legacy }];
  }
  return [];
}

export type ResolvedAiRuntime = {
  provider: AiProvider;
  apiKey: string;
  model: string;
};

export async function aiPublicStatus() {
  const [settings, configs] = await Promise.all([
    workspaceRow(),
    db.aiProviderConfig.findMany({
      select: { provider: true, chatModel: true, imageModel: true },
    }),
  ]);
  const byProvider = new Map(configs.map((row) => [row.provider, row]));
  const chatProvider =
    settings.aiChatProvider && byProvider.has(settings.aiChatProvider)
      ? (settings.aiChatProvider as AiProvider)
      : ((configs[0]?.provider as AiProvider | undefined) ?? null);
  const imageProvider =
    settings.aiImageProvider && byProvider.has(settings.aiImageProvider)
      ? (settings.aiImageProvider as AiProvider)
      : chatProvider;
  const chatConfig = chatProvider ? byProvider.get(chatProvider) : null;
  const imageConfig = imageProvider ? byProvider.get(imageProvider) : null;
  return {
    configured: Boolean(chatConfig),
    chatProvider,
    chatModel: chatConfig?.chatModel ?? null,
    imageProvider,
    imageModel: imageConfig?.imageModel ?? null,
    brandPalettes: normalizeBrandPalettes(settings.brandColors),
  };
}

export async function aiAdminState() {
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [settings, configs, dayAgg, monthAgg] = await Promise.all([
    workspaceRow(),
    db.aiProviderConfig.findMany(),
    db.aiMessage.aggregate({
      where: { role: "assistant", createdAt: { gte: dayAgo } },
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true, imageCount: true },
    }),
    db.aiMessage.aggregate({
      where: { role: "assistant", createdAt: { gte: monthAgo } },
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true, imageCount: true },
    }),
  ]);
  const byProvider = new Map(configs.map((row) => [row.provider, row]));
  const providers = AI_PROVIDERS.map((provider) => {
    const row = byProvider.get(provider);
    const meta = AI_PROVIDER_CATALOG[provider];
    return {
      provider,
      label: meta.label,
      shortCode: meta.shortCode,
      keyPlaceholder: meta.keyPlaceholder,
      docsUrl: meta.docsUrl,
      configured: Boolean(row),
      chatModel: row?.chatModel ?? meta.defaultChatModel,
      imageModel: row?.imageModel ?? meta.defaultImageModel,
      chatModels: meta.chatModels,
      imageModels: meta.imageModels,
      checkedAt: row?.checkedAt?.toISOString() ?? null,
      error: row?.error ?? null,
      updatedAt: row?.updatedAt?.toISOString() ?? null,
    };
  });
  const chatProvider =
    settings.aiChatProvider && byProvider.has(settings.aiChatProvider)
      ? (settings.aiChatProvider as AiProvider)
      : ((configs[0]?.provider as AiProvider | undefined) ?? null);
  const imageProvider =
    settings.aiImageProvider && byProvider.has(settings.aiImageProvider)
      ? (settings.aiImageProvider as AiProvider)
      : chatProvider;
  return {
    configured: configs.length > 0,
    chatProvider,
    imageProvider,
    dailyLimit: settings.aiDailyLimit,
    imageDailyLimit: settings.aiImageDailyLimit,
    brandPalettes: normalizeBrandPalettes(settings.brandColors),
    brandVoice: settings.brandVoice ?? "",
    providers,
    usage: {
      last24Hours: {
        messages: dayAgg._count._all,
        images: dayAgg._sum.imageCount ?? 0,
        inputTokens: dayAgg._sum.inputTokens ?? 0,
        outputTokens: dayAgg._sum.outputTokens ?? 0,
      },
      last30Days: {
        messages: monthAgg._count._all,
        images: monthAgg._sum.imageCount ?? 0,
        inputTokens: monthAgg._sum.inputTokens ?? 0,
        outputTokens: monthAgg._sum.outputTokens ?? 0,
      },
    },
  };
}

export async function saveAiProviderConfig(input: {
  provider: AiProvider;
  apiKey?: string;
  chatModel: string;
  imageModel: string;
}) {
  const existing = await db.aiProviderConfig.findUnique({
    where: { provider: input.provider },
  });
  const trimmedKey = input.apiKey?.trim() ?? "";
  if (!existing && !trimmedKey) {
    throw new AppError("Enter an API key to connect this provider.", 400);
  }
  const encryptedApiKey = trimmedKey
    ? encrypt(trimmedKey)
    : existing!.encryptedApiKey;

  await db.aiProviderConfig.upsert({
    where: { provider: input.provider },
    create: {
      provider: input.provider,
      encryptedApiKey,
      chatModel: input.chatModel.trim(),
      imageModel: input.imageModel.trim(),
      error: null,
    },
    update: {
      encryptedApiKey,
      chatModel: input.chatModel.trim(),
      imageModel: input.imageModel.trim(),
      ...(trimmedKey ? { error: null } : {}),
    },
  });

  const settings = await workspaceRow();
  if (!settings.aiChatProvider || !settings.aiImageProvider) {
    await db.workspaceSettings.update({
      where: { id: SETTINGS_ID },
      data: {
        aiChatProvider: settings.aiChatProvider ?? input.provider,
        aiImageProvider: settings.aiImageProvider ?? input.provider,
      },
    });
  }

  return aiAdminState();
}

export async function deleteAiProviderConfig(provider: AiProvider) {
  await db.aiProviderConfig.deleteMany({ where: { provider } });
  const [settings, remaining] = await Promise.all([
    workspaceRow(),
    db.aiProviderConfig.findMany({ select: { provider: true } }),
  ]);
  const fallback = remaining[0]?.provider ?? null;
  if (
    settings.aiChatProvider === provider ||
    settings.aiImageProvider === provider
  ) {
    await db.workspaceSettings.update({
      where: { id: SETTINGS_ID },
      data: {
        aiChatProvider:
          settings.aiChatProvider === provider
            ? fallback
            : settings.aiChatProvider,
        aiImageProvider:
          settings.aiImageProvider === provider
            ? fallback
            : settings.aiImageProvider,
      },
    });
  }
  return aiAdminState();
}

export async function saveAiWorkspaceSettings(input: {
  chatProvider?: AiProvider | null;
  imageProvider?: AiProvider | null;
  dailyLimit: number;
  imageDailyLimit: number;
  brandPalettes?: BrandPalette[];
  brandColors?: BrandColors;
  brandVoice: string;
}) {
  const configs = await db.aiProviderConfig.findMany({
    select: { provider: true },
  });
  const available = new Set(configs.map((row) => row.provider));
  if (input.chatProvider && !available.has(input.chatProvider)) {
    throw new AppError(
      `Save an API key for ${AI_PROVIDER_CATALOG[input.chatProvider].label} before selecting it for chat.`,
      400,
    );
  }
  if (input.imageProvider && !available.has(input.imageProvider)) {
    throw new AppError(
      `Save an API key for ${AI_PROVIDER_CATALOG[input.imageProvider].label} before selecting it for banner images.`,
      400,
    );
  }
  const palettes = normalizeBrandPalettes(
    input.brandPalettes !== undefined ? input.brandPalettes : input.brandColors,
  );
  await workspaceRow();
  await db.workspaceSettings.update({
    where: { id: SETTINGS_ID },
    data: {
      aiChatProvider: input.chatProvider ?? null,
      aiImageProvider: input.imageProvider ?? null,
      aiDailyLimit: input.dailyLimit,
      aiImageDailyLimit: input.imageDailyLimit,
      brandColors: palettes as unknown as Prisma.InputJsonValue,
      brandVoice: input.brandVoice.trim() || null,
    },
  });
  return aiAdminState();
}

export async function recordAiProviderCheck(
  provider: AiProvider,
  error: string | null,
) {
  await db.aiProviderConfig.update({
    where: { provider },
    data: {
      checkedAt: new Date(),
      error,
    },
  });
}

export async function getOptionalProviderApiKey(
  provider: AiProvider,
): Promise<string | undefined> {
  const row = await db.aiProviderConfig.findUnique({
    where: { provider },
    select: { encryptedApiKey: true },
  });
  return row ? decrypt(row.encryptedApiKey) : undefined;
}

export async function getStoredProviderCredentials(provider: AiProvider) {
  const row = await db.aiProviderConfig.findUnique({ where: { provider } });
  if (!row) {
    throw new AppError(
      `${AI_PROVIDER_CATALOG[provider].label} is not configured yet.`,
      409,
    );
  }
  return {
    provider,
    apiKey: decrypt(row.encryptedApiKey),
    chatModel: row.chatModel,
    imageModel: row.imageModel,
  };
}

export async function resolveAiRuntime(): Promise<{
  chat: ResolvedAiRuntime;
  image: ResolvedAiRuntime;
  brand: {
    businessName: string | null;
    logoUrl: string | null;
    palettes: BrandPalette[];
    voice: string | null;
  };
  limits: {
    dailyMessages: number;
    dailyImages: number;
  };
}> {
  const [settings, configs] = await Promise.all([
    workspaceRow(),
    db.aiProviderConfig.findMany(),
  ]);
  if (!configs.length) {
    throw new AppError(
      "AI assistant is not configured yet. Ask a workspace admin to add an OpenRouter, OpenAI, or Gemini API key in Connections.",
      409,
    );
  }
  const byProvider = new Map(configs.map((row) => [row.provider, row]));
  const chatRow =
    (settings.aiChatProvider
      ? byProvider.get(settings.aiChatProvider)
      : null) ?? configs[0]!;
  const imageRow =
    (settings.aiImageProvider
      ? byProvider.get(settings.aiImageProvider)
      : null) ?? chatRow;

  return {
    chat: {
      provider: chatRow.provider as AiProvider,
      apiKey: decrypt(chatRow.encryptedApiKey),
      model: chatRow.chatModel,
    },
    image: {
      provider: imageRow.provider as AiProvider,
      apiKey: decrypt(imageRow.encryptedApiKey),
      model: imageRow.imageModel,
    },
    brand: {
      businessName: settings.businessName,
      logoUrl: settings.logoUrl,
      palettes: normalizeBrandPalettes(settings.brandColors),
      voice: settings.brandVoice,
    },
    limits: {
      dailyMessages: settings.aiDailyLimit,
      dailyImages: settings.aiImageDailyLimit,
    },
  };
}

export async function enforceAiUsageLimit(
  kind: "chat" | "image",
  limit: number,
) {
  if (limit <= 0) return;
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  if (kind === "chat") {
    const used = await db.aiMessage.count({
      where: { role: "assistant", createdAt: { gte: dayAgo } },
    });
    if (used >= limit) {
      throw new AppError(
        `The workspace has reached its daily AI assistant limit (${limit} messages in 24 hours). An admin can raise this limit in Connections.`,
        429,
      );
    }
    return;
  }
  const agg = await db.aiMessage.aggregate({
    where: { role: "assistant", createdAt: { gte: dayAgo } },
    _sum: { imageCount: true },
  });
  const usedImages = agg._sum.imageCount ?? 0;
  if (usedImages >= limit) {
    throw new AppError(
      `The workspace has reached its daily AI banner image limit (${limit} images in 24 hours). An admin can raise this limit in Connections.`,
      429,
    );
  }
}
