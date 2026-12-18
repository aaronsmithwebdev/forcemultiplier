import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultTemplateContent } from "@templatical/types";
import { normalizeBrandPalettes } from "../lib/ai/config";
import {
  applyAiDesignUpdate,
  normalizeAiTemplateContent,
  validateEmailDesign,
} from "../lib/ai/email-schema";
import { detectImageContentType } from "../lib/ai/media";
import {
  callAiChat,
  generateAiImage,
  listAiProviderModels,
  sanitizeSchemaForGemini,
} from "../lib/ai/providers";

const PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

test("normalizeAiTemplateContent validates blocks, blocks raw HTML and unverified images, and compiles strict MJML", async () => {
  const allowedUrl =
    "https://project.supabase.co/storage/v1/object/public/email-template-assets/ai-hero-1234.png";
  const { content, warnings } = normalizeAiTemplateContent(
    {
      settings: {
        backgroundColor: "#f6f7f4",
        width: 600,
        textColor: "#1d3029",
        linkColor: "#256248",
      },
      blocks: [
        {
          type: "section",
          columns: "1",
          children: [
            [
              {
                type: "image",
                src: allowedUrl,
                alt: "Community walkers at sunrise",
                width: "full",
              },
              {
                type: "image",
                src: "https://evil.example.com/fake.png",
                alt: "Hallucinated image",
              },
              {
                type: "title",
                content: "Welcome {{contact.FirstName|there}}",
                level: 1,
                textAlign: "left",
              },
              {
                type: "paragraph",
                content:
                  "Thank you for supporting our mission.\n\nEvery step counts.",
              },
              {
                type: "button",
                text: "Donate now",
                url: "javascript:alert(1)",
                backgroundColor: "#256248",
                textColor: "#ffffff",
              },
              {
                type: "html",
                content: "<div>Raw HTML should be stripped</div>",
              },
            ],
          ],
        },
      ],
    },
    { allowedImageUrls: new Set([allowedUrl]) },
  );

  assert.equal(content.blocks.length, 1);
  assert.equal(warnings.length, 2);
  const section = content.blocks[0]!;
  assert.equal(section.type, "section");
  assert.equal(section.children[0]!.length, 4);
  const button = section.children[0]![3]!;
  assert.equal(button.type, "button");
  assert.equal(button.url, "https://example.org");

  const validation = await validateEmailDesign(content);
  assert.equal(validation.ok, true, validation.errors.join("; "));
});

test("applyAiDesignUpdate supports targeted section patch operations", () => {
  const base = createDefaultTemplateContent();
  const initial = normalizeAiTemplateContent(
    {
      settings: base.settings,
      blocks: [
        {
          id: "sec-hero",
          type: "section",
          columns: "1",
          children: [[{ type: "title", content: "Old Hero", level: 1 }]],
        },
        {
          id: "sec-body",
          type: "section",
          columns: "1",
          children: [[{ type: "paragraph", content: "<p>Keep me</p>" }]],
        },
      ],
    },
    { allowedImageUrls: new Set() },
  ).content;

  const patched = applyAiDesignUpdate(
    initial,
    {
      mode: "patch",
      summary: "Update hero and add CTA",
      operations: [
        {
          action: "replace_section",
          sectionId: "sec-hero",
          section: {
            type: "section",
            columns: "1",
            children: [[{ type: "title", content: "New Hero", level: 1 }]],
          },
        },
        {
          action: "insert_section",
          index: 2,
          section: {
            type: "section",
            columns: "1",
            children: [
              [
                {
                  type: "button",
                  text: "Join us",
                  url: "https://mito.org.au",
                },
              ],
            ],
          },
        },
      ],
    },
    new Set(),
  );

  assert.equal(patched.content.blocks.length, 3);
  const hero = patched.content.blocks[0]!;
  assert.equal(hero.type, "section");
  assert.equal(hero.id, "sec-hero");
  const title = hero.children[0]![0]!;
  assert.equal(title.type, "title");
  assert.equal(title.content, "New Hero");
  const body = patched.content.blocks[1]!;
  assert.equal(body.id, "sec-body");
});

test("detectImageContentType identifies PNG and rejects non-image bytes", () => {
  assert.equal(detectImageContentType(PNG_BYTES), "image/png");
  assert.throws(() => detectImageContentType(Buffer.from("not an image")));
});

test("sanitizeSchemaForGemini strips unsupported JSON schema keywords", () => {
  const cleaned = sanitizeSchemaForGemini({
    type: "object",
    additionalProperties: false,
    $schema: "https://json-schema.org/draft/2020-12/schema",
    properties: {
      ratio: { type: "string", default: "16:9" },
    },
  }) as Record<string, unknown>;
  assert.equal("additionalProperties" in cleaned, false);
  assert.equal("$schema" in cleaned, false);
  const props = cleaned.properties as Record<string, Record<string, unknown>>;
  assert.equal("default" in props.ratio!, false);
});

test("callAiChat streams text and tool calls for OpenRouter/OpenAI and Gemini", async () => {
  const sseChunks = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: "Hello " } }] })}\n\n`,
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            content: "world",
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                function: {
                  name: "list_media_assets",
                  arguments: '{"search":',
                },
              },
            ],
          },
        },
      ],
    })}\n\n`,
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, function: { arguments: '"hero"}' } }],
          },
        },
      ],
      usage: { prompt_tokens: 120, completion_tokens: 35 },
    })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");

  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  const openRouterFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    return new Response(sseChunks, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  };

  let deltas = "";
  const orResult = await callAiChat(
    {
      provider: "openrouter",
      apiKey: "sk-or-test",
      model: "anthropic/claude-sonnet-4",
    },
    [{ role: "user", content: "Build an email" }],
    [],
    {
      fetchImpl: openRouterFetch,
      onTextDelta: (d) => {
        deltas += d;
      },
    },
  );
  assert.equal(capturedUrl, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(capturedHeaders["X-Title"], "ForceMultiplier Email Builder");
  assert.equal(deltas, "Hello world");
  assert.equal(orResult.toolCalls.length, 1);
  assert.equal(orResult.toolCalls[0]!.name, "list_media_assets");
  assert.deepEqual(orResult.toolCalls[0]!.arguments, { search: "hero" });
  assert.equal(orResult.inputTokens, 120);
  assert.equal(orResult.outputTokens, 35);

  const geminiSse = `data: ${JSON.stringify({
    candidates: [
      {
        content: {
          parts: [
            { text: "Updating layout." },
            {
              functionCall: {
                name: "suggest_campaign_metadata",
                args: { subject: "Join our spring walk" },
              },
            },
          ],
        },
      },
    ],
    usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 20 },
  })}\n\n`;

  let geminiKeyHeader = "";
  const geminiFetch: typeof fetch = async (_input, init) => {
    geminiKeyHeader = ((init?.headers ?? {}) as Record<string, string>)[
      "x-goog-api-key"
    ]!;
    return new Response(geminiSse, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  };

  const gemResult = await callAiChat(
    { provider: "gemini", apiKey: "AIza-test", model: "gemini-2.5-pro" },
    [{ role: "user", content: "Suggest a subject" }],
    [],
    { fetchImpl: geminiFetch, onTextDelta: () => {} },
  );
  assert.equal(geminiKeyHeader, "AIza-test");
  assert.equal(gemResult.text, "Updating layout.");
  assert.equal(gemResult.toolCalls[0]!.name, "suggest_campaign_metadata");
  assert.deepEqual(gemResult.toolCalls[0]!.arguments, {
    subject: "Join our spring walk",
  });
});

test("generateAiImage decodes banner images across OpenAI, Gemini, and OpenRouter", async () => {
  const b64 = PNG_BYTES.toString("base64");

  const openAiImg = await generateAiImage(
    { provider: "openai", apiKey: "sk-test", model: "gpt-image-1" },
    { prompt: "Sunrise banner", aspectRatio: "16:9" },
    async () => Response.json({ data: [{ b64_json: b64 }] }),
  );
  assert.equal(detectImageContentType(openAiImg.bytes), "image/png");

  const geminiImg = await generateAiImage(
    {
      provider: "gemini",
      apiKey: "AIza-test",
      model: "gemini-2.5-flash-image",
    },
    { prompt: "Sunrise banner", aspectRatio: "16:9" },
    async () =>
      Response.json({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { mimeType: "image/png", data: b64 } }],
            },
          },
        ],
      }),
  );
  assert.equal(detectImageContentType(geminiImg.bytes), "image/png");

  const openRouterImg = await generateAiImage(
    {
      provider: "openrouter",
      apiKey: "sk-or-test",
      model: "google/gemini-2.5-flash-image",
    },
    { prompt: "Sunrise banner", aspectRatio: "16:9" },
    async () =>
      Response.json({
        choices: [
          {
            message: {
              images: [{ image_url: { url: `data:image/png;base64,${b64}` } }],
            },
          },
        ],
      }),
  );
  assert.equal(detectImageContentType(openRouterImg.bytes), "image/png");
});

test("listAiProviderModels parses live chat and image models for OpenRouter, OpenAI, and Gemini", async () => {
  let openRouterUrl = "";
  const orModels = await listAiProviderModels(
    "openrouter",
    "sk-or-test",
    async (input) => {
      openRouterUrl = String(input);
      return Response.json({
        data: [
          {
            id: "openrouter/auto",
            name: "Auto Router",
            architecture: { output_modalities: ["text"] },
            supported_parameters: [],
          },
          {
            id: "anthropic/claude-sonnet-4.5",
            name: "Claude Sonnet 4.5",
            created: 200,
            architecture: { output_modalities: ["text"] },
            supported_parameters: ["tools", "temperature"],
          },
          {
            id: "legacy/no-tools-model",
            name: "Legacy Text Only",
            created: 100,
            architecture: { output_modalities: ["text"] },
            supported_parameters: ["temperature"],
          },
          {
            id: "google/gemini-2.5-flash-image",
            name: "Gemini 2.5 Flash Image",
            created: 300,
            architecture: { output_modalities: ["image", "text"] },
            supported_parameters: [],
          },
        ],
      });
    },
  );
  assert.equal(
    openRouterUrl,
    "https://openrouter.ai/api/v1/models?output_modalities=all",
  );
  assert.equal(orModels.source, "live");
  assert.deepEqual(
    orModels.chatModels.map((m) => m.id),
    ["openrouter/auto", "anthropic/claude-sonnet-4.5"],
  );
  assert.deepEqual(
    orModels.imageModels.map((m) => m.id),
    ["google/gemini-2.5-flash-image"],
  );

  const openAiModels = await listAiProviderModels(
    "openai",
    "sk-test",
    async () =>
      Response.json({
        data: [
          { id: "gpt-4.1", created: 200 },
          { id: "gpt-image-1", created: 300 },
          { id: "text-embedding-3-large", created: 100 },
        ],
      }),
  );
  assert.deepEqual(
    openAiModels.chatModels.map((m) => m.id),
    ["gpt-4.1"],
  );
  assert.deepEqual(
    openAiModels.imageModels.map((m) => m.id),
    ["gpt-image-1"],
  );

  const geminiModels = await listAiProviderModels(
    "gemini",
    "AIza-test",
    async () =>
      Response.json({
        models: [
          {
            name: "models/gemini-2.5-pro",
            displayName: "Gemini 2.5 Pro",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/gemini-2.5-flash-image",
            displayName: "Gemini 2.5 Flash Image",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/text-embedding-004",
            displayName: "Embedding",
            supportedGenerationMethods: ["embedContent"],
          },
        ],
      }),
  );
  assert.deepEqual(
    geminiModels.chatModels.map((m) => m.id),
    ["gemini-2.5-pro"],
  );
  assert.deepEqual(
    geminiModels.imageModels.map((m) => m.id),
    ["gemini-2.5-flash-image"],
  );
});

test("normalizeBrandPalettes handles multiple named palettes and legacy single-object format", () => {
  const palettes = normalizeBrandPalettes([
    {
      name: "Bloody Long Walk",
      primary: "#C8102E",
      accent: "#111111",
      background: "#ffffff",
      text: "#222222",
      notes: "High-energy event emails",
    },
    {
      name: "Mito Foundation",
      primary: "#256248",
      accent: "not-a-hex",
      background: "#f6f7f4",
      text: "#1d3029",
    },
    {
      name: "   ",
      primary: "#000000",
    },
  ]);
  assert.equal(palettes.length, 2);
  assert.equal(palettes[0]!.id, "bloody-long-walk");
  assert.equal(palettes[0]!.primary, "#c8102e");
  assert.equal(palettes[0]!.notes, "High-energy event emails");
  assert.equal(palettes[1]!.id, "mito-foundation");
  assert.equal(palettes[1]!.accent, undefined);

  const migrated = normalizeBrandPalettes({
    primary: "#256248",
    accent: "#d4a36a",
  });
  assert.equal(migrated.length, 1);
  assert.equal(migrated[0]!.id, "default");
  assert.equal(migrated[0]!.primary, "#256248");
});

test("normalizeAiTemplateContent preserves section callout borders and wrappers and renders valid MJML", async () => {
  const { content } = normalizeAiTemplateContent(
    {
      settings: {
        backgroundColor: "#ffffff",
        width: 600,
        textColor: "#333333",
        linkColor: "#247c15",
      },
      blocks: [
        {
          type: "section",
          columns: "1",
          border: {
            left: { width: 4, style: "solid", color: "#247C15" },
          },
          wrapper: {
            backgroundColor: "#ffffff",
            padding: { top: 12, right: 16, bottom: 12, left: 16 },
          },
          styles: {
            backgroundColor: "#EDF6EB",
            padding: { top: 16, right: 20, bottom: 16, left: 20 },
          },
          children: [
            [
              {
                type: "paragraph",
                content:
                  "<p>Important supporter update inside a callout box.</p>",
              },
            ],
          ],
        },
      ],
    },
    { allowedImageUrls: new Set() },
  );

  const section = content.blocks[0]!;
  assert.equal(section.type, "section");
  assert.equal(section.border?.left.width, 4);
  assert.equal(section.border?.left.color, "#247c15");
  assert.equal(section.border?.top.width, 0);
  assert.equal(section.wrapper?.backgroundColor, "#ffffff");

  const validation = await validateEmailDesign(content);
  assert.equal(validation.ok, true, validation.errors.join("; "));
});

test("callAiChat and generateAiImage forward multiple attached reference images across providers", async () => {
  const b64 = PNG_BYTES.toString("base64");
  const imgA = { bytes: PNG_BYTES, contentType: "image/png" };
  const imgB = { bytes: PNG_BYTES, contentType: "image/png" };

  let openRouterChatBody: Record<string, unknown> | null = null;
  await callAiChat(
    {
      provider: "openrouter",
      apiKey: "sk-or-test",
      model: "google/gemini-2.5-pro",
    },
    [
      {
        role: "user",
        content: "Put image 1 in the email",
        images: [imgA, imgB],
      },
    ],
    [],
    {
      fetchImpl: async (_url, init) => {
        openRouterChatBody = JSON.parse(String(init?.body));
        return Response.json({
          choices: [{ message: { content: "Done" } }],
        });
      },
    },
  );
  const orUserMsg = (
    openRouterChatBody as unknown as { messages: { content: unknown[] }[] }
  ).messages[0]!;
  assert.equal(Array.isArray(orUserMsg.content), true);
  assert.equal(orUserMsg.content.length, 3);

  let geminiChatBody: Record<string, unknown> | null = null;
  await callAiChat(
    { provider: "gemini", apiKey: "AIza-test", model: "gemini-2.5-pro" },
    [{ role: "user", content: "Describe these", images: [imgA, imgB] }],
    [],
    {
      fetchImpl: async (_url, init) => {
        geminiChatBody = JSON.parse(String(init?.body));
        return Response.json({
          candidates: [{ content: { parts: [{ text: "Nice photos" }] } }],
        });
      },
    },
  );
  const gemParts = (
    geminiChatBody as unknown as { contents: { parts: unknown[] }[] }
  ).contents[0]!.parts;
  assert.equal(gemParts.length, 3);

  let openRouterImageBody: Record<string, unknown> | null = null;
  await generateAiImage(
    {
      provider: "openrouter",
      apiKey: "sk-or-test",
      model: "google/gemini-2.5-flash-image",
    },
    {
      prompt: "Create banner using these photos",
      aspectRatio: "16:9",
      referenceImages: [imgA, imgB],
    },
    async (_url, init) => {
      openRouterImageBody = JSON.parse(String(init?.body));
      return Response.json({
        choices: [
          {
            message: {
              images: [{ image_url: { url: `data:image/png;base64,${b64}` } }],
            },
          },
        ],
      });
    },
  );
  const orImgContent = (
    openRouterImageBody as unknown as { messages: { content: unknown[] }[] }
  ).messages[0]!.content;
  assert.equal(orImgContent.length, 3);

  let openAiEditUrl = "";
  let openAiImageFields = 0;
  await generateAiImage(
    { provider: "openai", apiKey: "sk-test", model: "gpt-image-1" },
    {
      prompt: "Combine into banner",
      aspectRatio: "16:9",
      referenceImages: [imgA, imgB],
    },
    async (url, init) => {
      openAiEditUrl = String(url);
      const form = init?.body as FormData;
      openAiImageFields = form.getAll("image[]").length;
      return Response.json({ data: [{ b64_json: b64 }] });
    },
  );
  assert.equal(openAiEditUrl, "https://api.openai.com/v1/images/edits");
  assert.equal(openAiImageFields, 2);
});
