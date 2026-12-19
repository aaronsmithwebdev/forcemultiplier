import { Prisma } from "@prisma/client";
import type { MergeTag, TemplateContent } from "@templatical/types";
import { db } from "../db";
import { saveCampaign, getCampaign } from "../campaigns";
import {
  getTemplate,
  saveTemplate,
  templateMergeTags,
} from "../email-templates";
import { AppError } from "../errors";
import {
  enforceAiUsageLimit,
  resolveAiRuntime,
  type BrandPalette,
} from "./config";
import {
  applyAiDesignUpdate,
  collectImageUrls,
  validateEmailDesign,
  type DesignPatchInput,
} from "./email-schema";
import {
  fetchWorkspaceReferenceImage,
  isWorkspaceAssetUrl,
  listWorkspaceMediaAssets,
  uploadAiGeneratedImage,
} from "./media";
import {
  callAiChat,
  generateAiImage,
  type AiInlineImage,
  type AiToolDefinition,
  type AiTurnMessage,
  type BannerAspectRatio,
} from "./providers";

export type AiScope =
  | { kind: "campaign"; id: string }
  | { kind: "template"; id: string }
  | { kind: "journey_email"; id: string };

export type AttachedImageItem = {
  url: string;
  filename?: string;
};

export type GeneratedBannerItem = {
  url: string;
  filename: string;
  alt: string;
  prompt: string;
  aspectRatio: BannerAspectRatio;
};

export type SuggestedMetadata = {
  subject?: string;
  preheader?: string;
};

export type ClientAiMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  provider?: string | null;
  model?: string | null;
  attachments?: AttachedImageItem[];
  generatedImages: GeneratedBannerItem[];
  suggestedMetadata: SuggestedMetadata | null;
  designApplied: boolean;
  designSummary: string | null;
  canRevert: boolean;
  createdAt: string;
};

export type AiStreamEvent =
  | { type: "status"; message: string }
  | { type: "text"; delta: string }
  | { type: "image"; image: GeneratedBannerItem }
  | {
      type: "design";
      content: TemplateContent;
      summary: string;
      warnings: string[];
    }
  | { type: "metadata"; metadata: SuggestedMetadata }
  | { type: "done"; message: ClientAiMessage }
  | { type: "error"; error: string };

function serializeMessage(row: {
  id: string;
  role: string;
  text: string;
  provider: string | null;
  model: string | null;
  generatedImages: Prisma.JsonValue | null;
  suggestedMetadata: Prisma.JsonValue | null;
  designApplied: boolean;
  designSummary: string | null;
  beforeContent: Prisma.JsonValue | null;
  createdAt: Date;
}): ClientAiMessage {
  const role = row.role === "user" ? "user" : "assistant";
  return {
    id: row.id,
    role,
    text: row.text,
    provider: row.provider,
    model: row.model,
    attachments:
      role === "user" && Array.isArray(row.generatedImages)
        ? (row.generatedImages as unknown as AttachedImageItem[])
        : [],
    generatedImages:
      role === "assistant" && Array.isArray(row.generatedImages)
        ? (row.generatedImages as unknown as GeneratedBannerItem[])
        : [],
    suggestedMetadata:
      row.suggestedMetadata && typeof row.suggestedMetadata === "object"
        ? (row.suggestedMetadata as unknown as SuggestedMetadata)
        : null,
    designApplied: row.designApplied,
    designSummary: row.designSummary,
    canRevert: Boolean(row.designApplied && row.beforeContent),
    createdAt: row.createdAt.toISOString(),
  };
}

function conversationWhere(scope: AiScope) {
  if (scope.kind === "campaign") return { campaignId: scope.id };
  if (scope.kind === "journey_email") return { journeyEmailId: scope.id };
  return { templateId: scope.id };
}

async function getOrCreateConversation(scope: AiScope) {
  const where = conversationWhere(scope);
  return db.aiConversation.upsert({
    where,
    create: where,
    update: {},
  });
}

export async function getAiConversationHistory(
  scope: AiScope,
): Promise<ClientAiMessage[]> {
  const conversation = await db.aiConversation.findUnique({
    where: conversationWhere(scope),
    select: {
      messages: {
        orderBy: { createdAt: "asc" },
        take: 100,
        select: {
          id: true,
          role: true,
          text: true,
          provider: true,
          model: true,
          generatedImages: true,
          suggestedMetadata: true,
          designApplied: true,
          designSummary: true,
          beforeContent: true,
          createdAt: true,
        },
      },
    },
  });
  return (conversation?.messages ?? []).map(serializeMessage);
}

export async function clearAiConversation(scope: AiScope) {
  await db.aiConversation.deleteMany({ where: conversationWhere(scope) });
  return { ok: true };
}

export async function revertAiMessage(messageId: string, userId: string) {
  const msg = await db.aiMessage.findUnique({
    where: { id: messageId },
    select: {
      id: true,
      beforeContent: true,
      conversation: {
        select: { campaignId: true, templateId: true, journeyEmailId: true },
      },
    },
  });
  if (!msg || !msg.beforeContent) {
    throw new AppError(
      "This AI edit does not have a saved state to revert to.",
      404,
    );
  }
  const content = msg.beforeContent as unknown as TemplateContent;
  if (msg.conversation.campaignId) {
    await saveCampaign(msg.conversation.campaignId, { content }, userId, {
      automatic: false,
      label: "Reverted AI edit",
    });
  } else if (msg.conversation.templateId) {
    await saveTemplate(msg.conversation.templateId, { content }, userId, {
      automatic: false,
      label: "Reverted AI edit",
    });
  } else if (msg.conversation.journeyEmailId) {
    const row = await db.journeyEmail.findUnique({
      where: { id: msg.conversation.journeyEmailId },
      include: { version: { select: { status: true } } },
    });
    if (!row || row.version.status !== "draft") {
      throw new AppError("Only draft journey emails can be reverted.", 409);
    }
    await db.journeyEmail.update({
      where: { id: row.id },
      data: { content: content as unknown as Prisma.InputJsonValue },
    });
  }
  return { content };
}

function formatPaletteDescription(palette: BrandPalette) {
  const swatches = [
    palette.primary ? `primary ${palette.primary}` : null,
    palette.accent ? `accent ${palette.accent}` : null,
    palette.background ? `background ${palette.background}` : null,
    palette.surface ? `surface ${palette.surface}` : null,
    palette.text ? `text ${palette.text}` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const note = palette.notes ? ` — Notes: ${palette.notes}` : "";
  return `"${palette.name}" (${swatches || "no hex colors set"})${note}`;
}

function buildSystemPrompt(input: {
  scopeKind: "campaign" | "template" | "journey_email";
  name: string;
  hasAttachedFooter: boolean;
  brand: {
    businessName: string | null;
    logoUrl: string | null;
    palettes: BrandPalette[];
    voice: string | null;
  };
  selectedPalette: BrandPalette | null;
  mergeTags: MergeTag[];
  currentContent: TemplateContent;
}) {
  const tagList = input.mergeTags
    .slice(0, 40)
    .map((t) => `${t.value} (${t.label})`)
    .join(", ");

  let paletteLines: string;
  if (input.selectedPalette) {
    paletteLines = `- SELECTED BRAND PALETTE (use these exact colors for buttons, headings, accents, backgrounds, and banner art direction): ${formatPaletteDescription(input.selectedPalette)}`;
  } else if (input.brand.palettes.length === 1) {
    paletteLines = `- Brand Color Palette: ${formatPaletteDescription(input.brand.palettes[0]!)}`;
  } else if (input.brand.palettes.length > 1) {
    paletteLines = [
      "- Available Brand Color Palettes (pick the palette that best matches the campaign name or user prompt; default to the first if unspecified):",
      ...input.brand.palettes.map(
        (palette) => `  * ${formatPaletteDescription(palette)}`,
      ),
    ].join("\n");
  } else {
    paletteLines =
      "- Default palette: primary #256248 (forest green), dark #123c2e, warm accent #d4a36a, background #f6f7f4, surface #ffffff, ink #1d3029.";
  }

  const brandLines = [
    input.brand.businessName
      ? `- Organization / Business Name: ${input.brand.businessName}`
      : null,
    input.brand.logoUrl
      ? `- Official Logo URL (valid & ready to use in image blocks): ${input.brand.logoUrl}`
      : null,
    paletteLines,
    input.brand.voice
      ? `- Brand Voice & Guidelines: ${input.brand.voice}`
      : null,
  ]
    .filter(Boolean)
    .join("\n");

  return `You are an expert email marketing designer and copywriter embedded inside ForceMultiplier's visual email builder.
You help users create, refine, and design responsive email campaigns and banner images through back-and-forth conversation.

CONTEXT:
- Editing a ${input.scopeKind}: "${input.name}"
- Attached workspace footer: ${
    input.hasAttachedFooter
      ? "YES — an official compliance/unsubscribe footer is automatically appended below your email. Do NOT add a duplicate unsubscribe footer or copyright block."
      : "None currently attached."
  }
${brandLines}
- Available personalization merge tags (Liquid syntax): ${tagList || "{{contact.FirstName|there}}, {{contact.LastName}}, {{contact.Email}}"}

CRITICAL RULES FOR BUILDING EMAILS:
1. Always use the \`update_email_design\` tool to apply changes to the email canvas—never paste raw JSON or HTML into chat replies.
2. NEVER invent or guess external image URLs (no unsplash, no example.com, no placeholder URLs). For any image block, you MUST only use:
   - Any image URL the user attached in the chat, OR
   - The official workspace logo URL above, OR
   - An image URL already present in the current email JSON, OR
   - An asset returned by \`list_media_assets\`, OR
   - A brand-new banner you generate with \`generate_banner_image\`.
3. When the user attaches images in chat:
   - If they ask to place an attached image directly in the email, insert its exact URL into an \`image\` block in \`update_email_design\` with descriptive \`alt\` text based on what you see in the image.
   - If they ask to use attached image(s) as inspiration/reference when creating a banner, pass their URL(s) in \`referenceImageUrls\` to \`generate_banner_image\`.
   - When no suitable hero image is attached and the user asks for a new email design or hero banner, proactively call \`generate_banner_image\` first and place its returned URL into an \`image\` block.
4. Use \`mode: "replace"\` when building from a blank email or doing a full redesign. Use \`mode: "patch"\` with \`operations\` when modifying, adding, or removing specific sections of an existing design so untouched sections stay intact.
5. Design with clean hierarchy, generous padding, high contrast, scannable paragraphs, clear CTA buttons, and mobile-friendly column layouts (\`columns\`: "1" | "2" | "3" | "2-1" | "1-2").
   - For call-out boxes (e.g., light tinted box with a colored left accent stripe), set \`styles.backgroundColor\` to the tint color, add \`border: { top: {width:0,style:"solid",color:"#000000"}, right: {width:0,style:"solid",color:"#000000"}, bottom: {width:0,style:"solid",color:"#000000"}, left: {width:4,style:"solid",color:"#PRIMARY"} }\`, and optionally \`wrapper: { backgroundColor: "#ffffff", padding: {top:12,right:16,bottom:12,left:16} }\` so the callout box sits neatly inset on the white background.
6. Every \`image\` block must have descriptive \`alt\` text. Use \`width: "full"\` for hero banners.
7. Never use raw \`html\` blocks. Supported leaf blocks inside section columns (\`children: Block[][]\`):
   - \`title\`: { type: "title", content: string, level: 1|2|3|4, textAlign: "left"|"center"|"right", color?: "#hex", styles: { padding: {top,right,bottom,left} } }
   - \`paragraph\`: { type: "paragraph", content: "<p>HTML rich text with <strong>, <em>, <a href='...'>, <ul><li>...</p>", styles: { padding } }
   - \`image\`: { type: "image", src: "https://...", alt: string, width: "full"|number, align: "left"|"center"|"right", borderRadius?: number, linkUrl?: string, styles: { padding } }
   - \`button\`: { type: "button", text: string, url: "https://...", backgroundColor: "#hex", textColor: "#hex", borderRadius: number, fontSize: number, align: "left"|"center"|"right", buttonPadding: {top,right,bottom,left}, styles: { padding } }
   - \`divider\`: { type: "divider", lineStyle: "solid"|"dashed"|"dotted", color: "#hex", thickness: number, width: "full"|"80%"|number, styles: { padding } }
   - \`spacer\`: { type: "spacer", height: number, styles: { padding } }
   - \`table\`: { type: "table", hasHeaderRow: boolean, headerBackgroundColor: "#hex", borderColor: "#hex", borderWidth: number, cellPadding: number, fontSize: number, textAlign: "left"|"center"|"right", rows: [{ cells: [{ content: string }] }], styles: { padding } }
8. For campaigns, when creating or substantially updating an email, also call \`suggest_campaign_metadata\` with a compelling subject line and preheader text.
9. Keep chat responses concise, helpful, and collaborative—explain what you changed and suggest 1-2 natural next tweaks.

CURRENT EMAIL CANVAS JSON:
\`\`\`json
${JSON.stringify(input.currentContent)}
\`\`\``;
}

function buildTools(
  scopeKind: "campaign" | "template" | "journey_email",
): AiToolDefinition[] {
  const borderSideSchema = {
    type: "object",
    properties: {
      width: { type: "number" },
      style: { type: "string", enum: ["solid", "dashed", "dotted"] },
      color: { type: "string" },
    },
  };
  const borderSchema = {
    type: "object",
    properties: {
      top: borderSideSchema,
      right: borderSideSchema,
      bottom: borderSideSchema,
      left: borderSideSchema,
    },
  };
  const sectionSchema = {
    type: "object",
    properties: {
      id: { type: "string", description: "Optional stable ID" },
      type: { type: "string", enum: ["section"] },
      columns: { type: "string", enum: ["1", "2", "3", "2-1", "1-2"] },
      stackOnMobile: { type: "boolean" },
      borderRadius: { type: "number" },
      border: borderSchema,
      wrapper: {
        type: "object",
        properties: {
          backgroundColor: { type: "string" },
          borderRadius: { type: "number" },
          padding: {
            type: "object",
            properties: {
              top: { type: "number" },
              right: { type: "number" },
              bottom: { type: "number" },
              left: { type: "number" },
            },
          },
        },
      },
      styles: {
        type: "object",
        properties: {
          backgroundColor: { type: "string" },
          padding: {
            type: "object",
            properties: {
              top: { type: "number" },
              right: { type: "number" },
              bottom: { type: "number" },
              left: { type: "number" },
            },
          },
        },
      },
      children: {
        type: "array",
        description:
          "Array of columns; each column is an array of leaf blocks (title, paragraph, image, button, divider, spacer, table).",
        items: {
          type: "array",
          items: { type: "object" },
        },
      },
    },
    required: ["type", "columns", "children"],
  };

  const tools: AiToolDefinition[] = [
    {
      name: "generate_banner_image",
      description:
        "Generate a custom banner or feature image for the email and host it permanently in the workspace media library. Returns a verified HTTPS URL you can place in an image block.",
      parameters: {
        type: "object",
        properties: {
          prompt: {
            type: "string",
            description:
              "Detailed visual art direction for the banner (subject, mood, lighting, composition, color palette, typography if any). Keep text minimal and legible.",
          },
          alt: {
            type: "string",
            description: "Accessible alt text describing the banner image.",
          },
          aspectRatio: {
            type: "string",
            enum: ["16:9", "21:9", "4:3", "1:1"],
            description:
              "Use 16:9 for hero banners, 21:9 for slim wide headers, 4:3 for feature cards, 1:1 for square thumbnails.",
          },
          slug: {
            type: "string",
            description: "Short filename label, e.g. spring-appeal-hero.",
          },
          referenceImageUrls: {
            type: "array",
            description:
              "Optional list of up to 4 workspace image URLs (e.g. user-uploaded photos, logos, or a previously generated banner) to guide or incorporate into the generated banner.",
            items: { type: "string" },
          },
          referenceImageUrl: {
            type: "string",
            description:
              "Optional single workspace image URL (shorthand for referenceImageUrls).",
          },
        },
        required: ["prompt", "alt", "aspectRatio"],
      },
    },
    {
      name: "list_media_assets",
      description:
        "List recently uploaded images in the workspace Media Library so you can reuse existing brand photography or graphics.",
      parameters: {
        type: "object",
        properties: {
          search: {
            type: "string",
            description: "Optional filename search filter.",
          },
        },
      },
    },
    {
      name: "update_email_design",
      description:
        "Apply a new or updated Templatical email design directly to the visual editor canvas. Validates strict MJML before applying.",
      parameters: {
        type: "object",
        properties: {
          mode: {
            type: "string",
            enum: ["replace", "patch"],
            description:
              "Use 'replace' for new emails or full redesigns (provide settings + blocks). Use 'patch' for targeted edits (provide operations).",
          },
          summary: {
            type: "string",
            description:
              "Short summary (under 80 chars) of what changed, used in version history.",
          },
          settings: {
            type: "object",
            properties: {
              backgroundColor: { type: "string" },
              width: { type: "number" },
              fontFamily: { type: "string" },
              textColor: { type: "string" },
              linkColor: { type: "string" },
              linkUnderline: { type: "boolean" },
              preheaderText: { type: "string" },
            },
          },
          blocks: {
            type: "array",
            description:
              "Full ordered list of section blocks (for mode='replace').",
            items: sectionSchema,
          },
          operations: {
            type: "array",
            description: "Targeted section edits (for mode='patch').",
            items: {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: ["insert_section", "replace_section", "remove_section"],
                },
                index: { type: "number" },
                sectionId: { type: "string" },
                section: sectionSchema,
              },
              required: ["action"],
            },
          },
        },
        required: ["mode", "summary"],
      },
    },
  ];

  if (scopeKind === "campaign" || scopeKind === "journey_email") {
    tools.push({
      name: "suggest_campaign_metadata",
      description:
        "Suggest a subject line and preheader for the campaign so the user can apply them in one click.",
      parameters: {
        type: "object",
        properties: {
          subject: { type: "string", description: "Email subject line." },
          preheader: {
            type: "string",
            description: "Short inbox preview text (40-100 chars).",
          },
        },
        required: ["subject"],
      },
    });
  }

  return tools;
}

export async function runAiChatTurn(
  input: {
    scope: AiScope;
    userId: string;
    message: string;
    currentContent: TemplateContent;
    referenceImageUrl?: string;
    attachedImages?: AttachedImageItem[];
    paletteId?: string;
  },
  emit: (event: AiStreamEvent) => void,
) {
  const runtime = await resolveAiRuntime();
  await enforceAiUsageLimit("chat", runtime.limits.dailyMessages);
  const selectedPalette = input.paletteId
    ? (runtime.brand.palettes.find((p) => p.id === input.paletteId) ?? null)
    : null;

  const mergedAttachments: AttachedImageItem[] = [];
  const seenAttachmentUrls = new Set<string>();
  for (const item of [
    ...(input.attachedImages ?? []),
    ...(input.referenceImageUrl ? [{ url: input.referenceImageUrl }] : []),
  ]) {
    const cleanUrl = item.url.trim();
    if (!cleanUrl || seenAttachmentUrls.has(cleanUrl)) continue;
    if (!isWorkspaceAssetUrl(cleanUrl)) continue;
    seenAttachmentUrls.add(cleanUrl);
    mergedAttachments.push({
      url: cleanUrl,
      ...(item.filename?.trim()
        ? { filename: item.filename.trim().slice(0, 120) }
        : {}),
    });
    if (mergedAttachments.length >= 6) break;
  }

  let targetName = "";
  let footerContent: TemplateContent | null = null;
  if (input.scope.kind === "campaign") {
    const campaign = await getCampaign(input.scope.id);
    targetName = campaign.name;
    footerContent =
      (campaign.footer?.content as unknown as TemplateContent | null) ?? null;
  } else if (input.scope.kind === "journey_email") {
    const journeyEmail = await db.journeyEmail.findUnique({
      where: { id: input.scope.id },
      include: {
        version: { select: { status: true } },
        footer: { select: { content: true } },
      },
    });
    if (!journeyEmail) throw new AppError("Journey email not found.", 404);
    if (journeyEmail.version.status !== "draft") {
      throw new AppError(
        "Create a new draft version of the journey to edit this email with AI.",
        409,
      );
    }
    targetName = journeyEmail.name;
    footerContent =
      (journeyEmail.footer?.content as unknown as TemplateContent | null) ??
      null;
  } else {
    const template = await getTemplate(input.scope.id);
    targetName = template.name;
  }

  const [mergeTags, conversation] = await Promise.all([
    templateMergeTags(),
    getOrCreateConversation(input.scope),
  ]);

  const recentRows = await db.aiMessage.findMany({
    where: { conversationId: conversation.id },
    orderBy: { createdAt: "desc" },
    take: 12,
    select: {
      role: true,
      text: true,
      generatedImages: true,
      designSummary: true,
    },
  });
  recentRows.reverse();

  await db.aiMessage.create({
    data: {
      conversationId: conversation.id,
      role: "user",
      text: input.message,
      createdBy: input.userId,
      generatedImages: mergedAttachments.length
        ? (mergedAttachments as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull,
    },
  });

  const beforeContent: TemplateContent = JSON.parse(
    JSON.stringify(input.currentContent),
  );
  let workingContent: TemplateContent = JSON.parse(
    JSON.stringify(input.currentContent),
  );
  const allowedImageUrls = collectImageUrls(workingContent);
  if (runtime.brand.logoUrl) allowedImageUrls.add(runtime.brand.logoUrl);
  for (const row of recentRows) {
    if (Array.isArray(row.generatedImages)) {
      for (const img of row.generatedImages as { url?: string }[]) {
        if (typeof img?.url === "string") allowedImageUrls.add(img.url);
      }
    }
  }
  for (const att of mergedAttachments) allowedImageUrls.add(att.url);

  const historyMessages: AiTurnMessage[] = recentRows.map((row) => {
    let content = row.text;
    if (row.role === "user") {
      if (Array.isArray(row.generatedImages) && row.generatedImages.length) {
        const items = (row.generatedImages as AttachedImageItem[])
          .filter((img) => typeof img?.url === "string")
          .map(
            (img, idx) => `${idx + 1}. ${img.filename || "image"} (${img.url})`,
          );
        if (items.length) {
          content = `${content}\n[Previously attached images: ${items.join("; ")}]`;
        }
      }
    } else if (row.role === "assistant") {
      const notes: string[] = [];
      if (row.designSummary)
        notes.push(`[Applied design: ${row.designSummary}]`);
      if (Array.isArray(row.generatedImages) && row.generatedImages.length) {
        const urls = (row.generatedImages as { url?: string }[])
          .map((img) => img.url)
          .filter(Boolean);
        if (urls.length) notes.push(`[Generated images: ${urls.join(", ")}]`);
      }
      if (notes.length) content = `${content}\n${notes.join(" ")}`;
    }
    return {
      role: row.role === "user" ? "user" : "assistant",
      content,
    };
  });

  const fetchedUserImages = mergedAttachments.length
    ? await Promise.all(
        mergedAttachments.map(async (att) => ({
          att,
          inline: await fetchWorkspaceReferenceImage(att.url),
        })),
      )
    : [];
  const inlineUserImages: AiInlineImage[] = fetchedUserImages
    .map((entry) => entry.inline)
    .filter((img): img is AiInlineImage => Boolean(img));

  const userPrompt = mergedAttachments.length
    ? `${input.message}\n\n[User attached ${mergedAttachments.length} workspace image${mergedAttachments.length > 1 ? "s" : ""} (shown in order above) — you can place any URL directly in an email image block OR pass URL(s) in referenceImageUrls to generate_banner_image:]\n${mergedAttachments
        .map(
          (att, idx) =>
            `${idx + 1}. ${att.filename || `Image ${idx + 1}`} — ${att.url}`,
        )
        .join("\n")}`
    : input.message;

  const messages: AiTurnMessage[] = [
    {
      role: "system",
      content: buildSystemPrompt({
        scopeKind: input.scope.kind,
        name: targetName,
        hasAttachedFooter: Boolean(footerContent),
        brand: runtime.brand,
        selectedPalette,
        mergeTags,
        currentContent: workingContent,
      }),
    },
    ...historyMessages,
    {
      role: "user",
      content: userPrompt,
      ...(inlineUserImages.length ? { images: inlineUserImages } : {}),
    },
  ];

  const tools = buildTools(input.scope.kind);
  const generatedImages: GeneratedBannerItem[] = [];
  let suggestedMetadata: SuggestedMetadata | null = null;
  let designApplied = false;
  let designSummary: string | null = null;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let assistantText = "";

  // ponytail: Cap at 4 tool-call rounds to fit Vercel's 60s function budget cleanly.
  const MAX_ROUNDS = 4;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const isFinalAllowedRound = round === MAX_ROUNDS - 1;
    let roundText = "";
    emit({
      type: "status",
      message: round === 0 ? "Thinking…" : "Finalizing response…",
    });

    const response = await callAiChat(
      runtime.chat,
      messages,
      isFinalAllowedRound ? [] : tools,
      {
        onTextDelta: (delta) => {
          roundText += delta;
          emit({ type: "text", delta });
        },
      },
    );

    totalInputTokens += response.inputTokens;
    totalOutputTokens += response.outputTokens;

    if (roundText) {
      assistantText += (assistantText ? "\n\n" : "") + roundText;
    }

    if (!response.toolCalls.length) {
      break;
    }

    messages.push({
      role: "assistant",
      content: response.text,
      toolCalls: response.toolCalls,
    });

    for (const call of response.toolCalls) {
      if (call.name === "list_media_assets") {
        emit({ type: "status", message: "Checking media library…" });
        const search =
          typeof call.arguments.search === "string"
            ? call.arguments.search
            : "";
        const assets = await listWorkspaceMediaAssets(search, 20);
        for (const asset of assets) allowedImageUrls.add(asset.url);
        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: JSON.stringify({
            logoUrl: runtime.brand.logoUrl,
            assets,
          }),
        });
        continue;
      }

      if (call.name === "generate_banner_image") {
        emit({ type: "status", message: "Generating banner image…" });
        try {
          await enforceAiUsageLimit("image", runtime.limits.dailyImages);
          const prompt =
            typeof call.arguments.prompt === "string"
              ? call.arguments.prompt.trim()
              : "";
          if (!prompt) throw new AppError("Image prompt is required.", 400);
          const rawRatio = call.arguments.aspectRatio;
          const aspectRatio: BannerAspectRatio =
            rawRatio === "21:9" ||
            rawRatio === "4:3" ||
            rawRatio === "1:1" ||
            rawRatio === "16:9"
              ? rawRatio
              : "16:9";
          const alt =
            typeof call.arguments.alt === "string" && call.arguments.alt.trim()
              ? call.arguments.alt.trim().slice(0, 240)
              : prompt.slice(0, 140);
          const slug =
            typeof call.arguments.slug === "string"
              ? call.arguments.slug
              : "banner";
          const rawRefUrls: string[] = [];
          if (Array.isArray(call.arguments.referenceImageUrls)) {
            for (const item of call.arguments.referenceImageUrls) {
              if (typeof item === "string" && item.trim())
                rawRefUrls.push(item.trim());
            }
          }
          if (
            typeof call.arguments.referenceImageUrl === "string" &&
            call.arguments.referenceImageUrl.trim()
          ) {
            rawRefUrls.push(call.arguments.referenceImageUrl.trim());
          }
          const uniqueRefUrls = [...new Set(rawRefUrls)].slice(0, 4);
          const referenceImages = (
            await Promise.all(
              uniqueRefUrls.map((u) => fetchWorkspaceReferenceImage(u)),
            )
          ).filter((img): img is AiInlineImage => Boolean(img));

          const paletteColorHint = selectedPalette
            ? [
                `Use the "${selectedPalette.name}" palette:`,
                selectedPalette.primary
                  ? `primary ${selectedPalette.primary}`
                  : null,
                selectedPalette.accent
                  ? `accent ${selectedPalette.accent}`
                  : null,
                selectedPalette.background
                  ? `background ${selectedPalette.background}`
                  : null,
              ]
                .filter(Boolean)
                .join(" ")
            : "";
          const bannerPrompt = paletteColorHint
            ? `${prompt}\n\n${paletteColorHint}`
            : prompt;

          const generated = await generateAiImage(runtime.image, {
            prompt: bannerPrompt,
            aspectRatio,
            referenceImages,
          });
          emit({ type: "status", message: "Saving banner to media library…" });
          const uploaded = await uploadAiGeneratedImage(generated.bytes, slug);
          allowedImageUrls.add(uploaded.url);
          const bannerItem: GeneratedBannerItem = {
            url: uploaded.url,
            filename: uploaded.filename,
            alt,
            prompt,
            aspectRatio,
          };
          generatedImages.push(bannerItem);
          emit({ type: "image", image: bannerItem });
          messages.push({
            role: "tool",
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({
              ok: true,
              url: uploaded.url,
              alt,
              aspectRatio,
            }),
          });
        } catch (cause) {
          messages.push({
            role: "tool",
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({
              ok: false,
              error:
                cause instanceof Error
                  ? cause.message
                  : "Image generation failed.",
            }),
          });
        }
        continue;
      }

      if (call.name === "update_email_design") {
        emit({ type: "status", message: "Validating email layout…" });
        const patchInput: DesignPatchInput = {
          mode: call.arguments.mode === "patch" ? "patch" : "replace",
          summary:
            typeof call.arguments.summary === "string" &&
            call.arguments.summary.trim()
              ? call.arguments.summary.trim().slice(0, 100)
              : "Updated email design",
          settings:
            call.arguments.settings &&
            typeof call.arguments.settings === "object"
              ? (call.arguments.settings as Record<string, unknown>)
              : undefined,
          blocks: Array.isArray(call.arguments.blocks)
            ? call.arguments.blocks
            : undefined,
          operations: Array.isArray(call.arguments.operations)
            ? (call.arguments.operations as DesignPatchInput["operations"])
            : undefined,
        };
        const normalized = applyAiDesignUpdate(
          workingContent,
          patchInput,
          allowedImageUrls,
        );
        const validation = await validateEmailDesign(
          normalized.content,
          footerContent,
        );
        if (!validation.ok) {
          messages.push({
            role: "tool",
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({
              ok: false,
              errors: validation.errors,
              warnings: [...normalized.warnings, ...validation.warnings],
              instruction:
                "Fix the validation errors above and call update_email_design again.",
            }),
          });
          continue;
        }

        workingContent = normalized.content;
        designApplied = true;
        designSummary = patchInput.summary;

        const label = `AI: ${patchInput.summary}`.slice(0, 80);
        if (input.scope.kind === "campaign") {
          await saveCampaign(
            input.scope.id,
            { content: workingContent },
            input.userId,
            { automatic: false, label },
          );
        } else if (input.scope.kind === "journey_email") {
          await db.journeyEmail.update({
            where: { id: input.scope.id },
            data: {
              content: workingContent as unknown as Prisma.InputJsonValue,
            },
          });
        } else {
          await saveTemplate(
            input.scope.id,
            { content: workingContent },
            input.userId,
            { automatic: false, label },
          );
        }

        const combinedWarnings = [
          ...normalized.warnings,
          ...validation.warnings,
        ];
        emit({
          type: "design",
          content: workingContent,
          summary: patchInput.summary,
          warnings: combinedWarnings,
        });
        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: JSON.stringify({
            ok: true,
            summary: patchInput.summary,
            warnings: combinedWarnings,
          }),
        });
        continue;
      }

      if (call.name === "suggest_campaign_metadata") {
        const subject =
          typeof call.arguments.subject === "string"
            ? call.arguments.subject.trim().slice(0, 200)
            : undefined;
        const preheader =
          typeof call.arguments.preheader === "string"
            ? call.arguments.preheader.trim().slice(0, 160)
            : undefined;
        if (subject || preheader) {
          suggestedMetadata = {
            ...(subject ? { subject } : {}),
            ...(preheader ? { preheader } : {}),
          };
          emit({ type: "metadata", metadata: suggestedMetadata });
        }
        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: JSON.stringify({ ok: true }),
        });
        continue;
      }

      messages.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: JSON.stringify({ ok: false, error: "Unknown tool." }),
      });
    }
  }

  if (!assistantText.trim()) {
    assistantText = designApplied
      ? `Done — ${designSummary || "updated your email design"}. Let me know if you'd like any adjustments!`
      : generatedImages.length
        ? "I've generated your banner image and saved it to your media library."
        : "I'm ready to help with your email design. What would you like to change?";
    emit({ type: "text", delta: assistantText });
  }

  const saved = await db.aiMessage.create({
    data: {
      conversationId: conversation.id,
      role: "assistant",
      text: assistantText.trim(),
      createdBy: input.userId,
      provider: runtime.chat.provider,
      model: runtime.chat.model,
      generatedImages: generatedImages.length
        ? (generatedImages as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull,
      suggestedMetadata: suggestedMetadata
        ? (suggestedMetadata as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull,
      designApplied,
      designSummary,
      beforeContent: designApplied
        ? (beforeContent as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull,
      afterContent: designApplied
        ? (workingContent as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      imageCount: generatedImages.length,
    },
    select: {
      id: true,
      role: true,
      text: true,
      provider: true,
      model: true,
      generatedImages: true,
      suggestedMetadata: true,
      designApplied: true,
      designSummary: true,
      beforeContent: true,
      createdAt: true,
    },
  });

  emit({ type: "done", message: serializeMessage(saved) });
}

export async function generateStandaloneBanner(input: {
  scope: AiScope;
  userId: string;
  prompt: string;
  alt?: string;
  aspectRatio: BannerAspectRatio;
  referenceImageUrl?: string;
  referenceImageUrls?: string[];
  paletteId?: string;
}) {
  const runtime = await resolveAiRuntime();
  await enforceAiUsageLimit("image", runtime.limits.dailyImages);

  const uniqueRefUrls = [
    ...new Set([
      ...(input.referenceImageUrls ?? []),
      ...(input.referenceImageUrl ? [input.referenceImageUrl] : []),
    ]),
  ]
    .filter((u) => isWorkspaceAssetUrl(u))
    .slice(0, 4);

  const referenceImages = (
    await Promise.all(uniqueRefUrls.map((u) => fetchWorkspaceReferenceImage(u)))
  ).filter((img): img is AiInlineImage => Boolean(img));

  const activePalette =
    (input.paletteId
      ? runtime.brand.palettes.find((p) => p.id === input.paletteId)
      : null) ??
    (runtime.brand.palettes.length === 1 ? runtime.brand.palettes[0] : null);

  const brandHint = [
    runtime.brand.businessName ? `Brand: ${runtime.brand.businessName}.` : "",
    activePalette ? `Palette: ${activePalette.name}.` : "",
    activePalette?.primary ? `Primary color: ${activePalette.primary}.` : "",
    activePalette?.accent ? `Accent color: ${activePalette.accent}.` : "",
    activePalette?.background
      ? `Background color: ${activePalette.background}.`
      : "",
    activePalette?.notes ? `Style note: ${activePalette.notes}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const fullPrompt = brandHint
    ? `${input.prompt}\n\n${brandHint}`
    : input.prompt;
  const generated = await generateAiImage(runtime.image, {
    prompt: fullPrompt,
    aspectRatio: input.aspectRatio,
    referenceImages,
  });
  const uploaded = await uploadAiGeneratedImage(generated.bytes, "banner");
  const banner: GeneratedBannerItem = {
    url: uploaded.url,
    filename: uploaded.filename,
    alt: (input.alt?.trim() || input.prompt.trim()).slice(0, 240),
    prompt: input.prompt.trim(),
    aspectRatio: input.aspectRatio,
  };

  const conversation = await getOrCreateConversation(input.scope);
  await db.aiMessage.create({
    data: {
      conversationId: conversation.id,
      role: "user",
      text: uniqueRefUrls.length
        ? `Refine banner: ${input.prompt.trim()}`
        : `Generate banner: ${input.prompt.trim()}`,
      createdBy: input.userId,
      generatedImages: uniqueRefUrls.length
        ? (uniqueRefUrls.map((url) => ({
            url,
          })) as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull,
    },
  });
  const saved = await db.aiMessage.create({
    data: {
      conversationId: conversation.id,
      role: "assistant",
      text: "Here's your new banner image — saved to your Media Library and ready to insert into your email.",
      createdBy: input.userId,
      provider: runtime.image.provider,
      model: runtime.image.model,
      generatedImages: [banner] as unknown as Prisma.InputJsonValue,
      imageCount: 1,
    },
    select: {
      id: true,
      role: true,
      text: true,
      provider: true,
      model: true,
      generatedImages: true,
      suggestedMetadata: true,
      designApplied: true,
      designSummary: true,
      beforeContent: true,
      createdAt: true,
    },
  });

  return { banner, message: serializeMessage(saved) };
}
