import { AppError } from "../errors";
import { appUrl } from "../security";
import type { AiProvider, ResolvedAiRuntime } from "./config";

export type AiToolDefinition = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

export type AiToolCall = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
};

export type AiInlineImage = {
  bytes: Buffer;
  contentType: string;
};

export type AiTurnMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string; images?: AiInlineImage[] }
  | { role: "assistant"; content: string; toolCalls?: AiToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export type AiChatResponse = {
  text: string;
  toolCalls: AiToolCall[];
  inputTokens: number;
  outputTokens: number;
};

export type BannerAspectRatio = "16:9" | "21:9" | "4:3" | "1:1";

export type AiImageRequest = {
  prompt: string;
  aspectRatio: BannerAspectRatio;
  referenceImage?: AiInlineImage;
  referenceImages?: AiInlineImage[];
};

export type AiImageResult = {
  bytes: Buffer;
  contentType: string;
};

function providerErrorMessage(
  provider: AiProvider,
  status: number,
  bodyText: string,
) {
  let detail = "";
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof parsed.error === "string") detail = parsed.error;
    else if (typeof parsed.error?.message === "string")
      detail = parsed.error.message;
    else if (typeof parsed.message === "string") detail = parsed.message;
  } catch {
    detail = bodyText.slice(0, 220);
  }
  const label =
    provider === "openrouter"
      ? "OpenRouter"
      : provider === "openai"
        ? "OpenAI"
        : "Gemini";
  if (status === 401 || status === 403) {
    return `${label} rejected the API key (${status}). Check your key in Connections.${detail ? ` ${detail}` : ""}`;
  }
  if (status === 429) {
    return `${label} rate limit or quota reached.${detail ? ` ${detail}` : ""}`;
  }
  return `${label} request failed (${status}).${detail ? ` ${detail}` : ""}`;
}

function safeJsonParse(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function openAiBaseHeaders(runtime: ResolvedAiRuntime): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${runtime.apiKey}`,
    "Content-Type": "application/json",
  };
  if (runtime.provider === "openrouter") {
    try {
      headers["HTTP-Referer"] = appUrl();
    } catch {
      headers["HTTP-Referer"] = "http://localhost:3000";
    }
    headers["X-Title"] = "ForceMultiplier Email Builder";
  }
  return headers;
}

function openAiEndpoint(provider: "openai" | "openrouter", path: string) {
  const base =
    provider === "openrouter"
      ? "https://openrouter.ai/api/v1"
      : "https://api.openai.com/v1";
  return `${base}${path}`;
}

export function sanitizeSchemaForGemini(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(sanitizeSchemaForGemini);
  if (!schema || typeof schema !== "object") return schema;
  const obj = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (
      key === "additionalProperties" ||
      key === "$schema" ||
      key === "default"
    ) {
      continue;
    }
    out[key] = sanitizeSchemaForGemini(value);
  }
  return out;
}

function toOpenAiMessages(messages: AiTurnMessage[]) {
  return messages.map((msg) => {
    if (msg.role === "tool") {
      return {
        role: "tool",
        tool_call_id: msg.toolCallId,
        content: msg.content,
      };
    }
    if (msg.role === "assistant" && msg.toolCalls?.length) {
      return {
        role: "assistant",
        content: msg.content || null,
        tool_calls: msg.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments),
          },
        })),
      };
    }
    if (msg.role === "user" && msg.images?.length) {
      return {
        role: "user",
        content: [
          { type: "text", text: msg.content },
          ...msg.images.map((img) => ({
            type: "image_url",
            image_url: {
              url: `data:${img.contentType};base64,${img.bytes.toString("base64")}`,
            },
          })),
        ],
      };
    }
    return { role: msg.role, content: msg.content };
  });
}

async function consumeSseLines(
  body: ReadableStream<Uint8Array>,
  onData: (data: string) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIndex: number;
    while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line.startsWith("data:")) {
        onData(line.slice(5).trim());
      }
    }
  }
  const trailing = buffer.trim();
  if (trailing.startsWith("data:")) {
    onData(trailing.slice(5).trim());
  }
}

async function callOpenAiCompatibleChat(
  runtime: ResolvedAiRuntime & { provider: "openai" | "openrouter" },
  messages: AiTurnMessage[],
  tools: AiToolDefinition[],
  options: {
    onTextDelta?: (delta: string) => void;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    maxTokens?: number;
  },
): Promise<AiChatResponse> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const stream = Boolean(options.onTextDelta);
  const payload: Record<string, unknown> = {
    model: runtime.model,
    messages: toOpenAiMessages(messages),
    ...(tools.length
      ? {
          tools: tools.map((tool) => ({
            type: "function",
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            },
          })),
          tool_choice: "auto",
        }
      : {}),
    ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
    ...(stream
      ? { stream: true, stream_options: { include_usage: true } }
      : {}),
  };

  const response = await fetchImpl(
    openAiEndpoint(runtime.provider, "/chat/completions"),
    {
      method: "POST",
      headers: openAiBaseHeaders(runtime),
      body: JSON.stringify(payload),
      signal: options.signal ?? AbortSignal.timeout(90000),
      cache: "no-store",
    },
  );

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new AppError(
      providerErrorMessage(runtime.provider, response.status, bodyText),
      response.status >= 400 && response.status < 500 ? response.status : 502,
    );
  }

  if (!stream || !response.body) {
    const data = (await response.json()) as {
      choices?: {
        message?: {
          content?: string | null;
          tool_calls?: {
            id?: string;
            function?: { name?: string; arguments?: string };
          }[];
        };
      }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const msg = data.choices?.[0]?.message;
    const text = typeof msg?.content === "string" ? msg.content : "";
    if (text && options.onTextDelta) options.onTextDelta(text);
    const toolCalls: AiToolCall[] = (msg?.tool_calls ?? [])
      .filter((tc) => tc.function?.name)
      .map((tc, index) => ({
        id: tc.id || `call_${index}`,
        name: tc.function!.name!,
        arguments: safeJsonParse(tc.function?.arguments ?? "{}"),
      }));
    return {
      text,
      toolCalls,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
    };
  }

  let text = "";
  let inputTokens = 0;
  let outputTokens = 0;
  const toolAcc = new Map<
    number,
    { id: string; name: string; argumentsRaw: string }
  >();

  await consumeSseLines(response.body, (chunk) => {
    if (!chunk || chunk === "[DONE]") return;
    let parsed: {
      choices?: {
        delta?: {
          content?: string | null;
          tool_calls?: {
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }[];
        };
      }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    try {
      parsed = JSON.parse(chunk);
    } catch {
      return;
    }
    if (parsed.usage) {
      inputTokens = parsed.usage.prompt_tokens ?? inputTokens;
      outputTokens = parsed.usage.completion_tokens ?? outputTokens;
    }
    const delta = parsed.choices?.[0]?.delta;
    if (typeof delta?.content === "string" && delta.content) {
      text += delta.content;
      options.onTextDelta?.(delta.content);
    }
    if (Array.isArray(delta?.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        const current = toolAcc.get(idx) ?? {
          id: tc.id || `call_${idx}`,
          name: "",
          argumentsRaw: "",
        };
        if (tc.id) current.id = tc.id;
        if (tc.function?.name) current.name += tc.function.name;
        if (tc.function?.arguments)
          current.argumentsRaw += tc.function.arguments;
        toolAcc.set(idx, current);
      }
    }
  });

  const toolCalls: AiToolCall[] = [...toolAcc.entries()]
    .sort(([a], [b]) => a - b)
    .filter(([, item]) => Boolean(item.name))
    .map(([, item]) => ({
      id: item.id,
      name: item.name,
      arguments: safeJsonParse(item.argumentsRaw),
    }));

  return { text, toolCalls, inputTokens, outputTokens };
}

function toGeminiPayload(
  messages: AiTurnMessage[],
  tools: AiToolDefinition[],
  maxTokens?: number,
) {
  const systemParts: { text: string }[] = [];
  const contents: { role: string; parts: Record<string, unknown>[] }[] = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      systemParts.push({ text: msg.content });
      continue;
    }
    if (msg.role === "user") {
      const parts: Record<string, unknown>[] = [{ text: msg.content }];
      for (const img of msg.images ?? []) {
        parts.push({
          inlineData: {
            mimeType: img.contentType,
            data: img.bytes.toString("base64"),
          },
        });
      }
      contents.push({ role: "user", parts });
      continue;
    }
    if (msg.role === "assistant") {
      const parts: Record<string, unknown>[] = [];
      if (msg.content) parts.push({ text: msg.content });
      for (const call of msg.toolCalls ?? []) {
        parts.push({
          functionCall: {
            name: call.name,
            args: call.arguments,
          },
        });
      }
      if (parts.length) contents.push({ role: "model", parts });
      continue;
    }
    if (msg.role === "tool") {
      let responseObj: Record<string, unknown>;
      try {
        const parsed = JSON.parse(msg.content);
        responseObj =
          parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : { result: parsed };
      } catch {
        responseObj = { result: msg.content };
      }
      const part = {
        functionResponse: {
          name: msg.name,
          response: responseObj,
        },
      };
      const prev = contents[contents.length - 1];
      if (
        prev &&
        prev.role === "user" &&
        prev.parts.every((p) => "functionResponse" in p)
      ) {
        prev.parts.push(part);
      } else {
        contents.push({ role: "user", parts: [part] });
      }
    }
  }

  return {
    ...(systemParts.length
      ? { systemInstruction: { parts: systemParts } }
      : {}),
    contents,
    ...(tools.length
      ? {
          tools: [
            {
              functionDeclarations: tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                parameters: sanitizeSchemaForGemini(tool.parameters),
              })),
            },
          ],
        }
      : {}),
    ...(maxTokens ? { generationConfig: { maxOutputTokens: maxTokens } } : {}),
  };
}

async function callGeminiChat(
  runtime: ResolvedAiRuntime,
  messages: AiTurnMessage[],
  tools: AiToolDefinition[],
  options: {
    onTextDelta?: (delta: string) => void;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    maxTokens?: number;
  },
): Promise<AiChatResponse> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const stream = Boolean(options.onTextDelta);
  const action = stream ? "streamGenerateContent?alt=sse" : "generateContent";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(runtime.model)}:${action}`;

  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": runtime.apiKey,
    },
    body: JSON.stringify(toGeminiPayload(messages, tools, options.maxTokens)),
    signal: options.signal ?? AbortSignal.timeout(90000),
    cache: "no-store",
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new AppError(
      providerErrorMessage("gemini", response.status, bodyText),
      response.status >= 400 && response.status < 500 ? response.status : 502,
    );
  }

  let text = "";
  const toolCalls: AiToolCall[] = [];
  let inputTokens = 0;
  let outputTokens = 0;

  const handleCandidateChunk = (chunk: {
    candidates?: {
      content?: {
        parts?: {
          text?: string;
          functionCall?: { name?: string; args?: Record<string, unknown> };
        }[];
      };
    }[];
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
    };
  }) => {
    if (chunk.usageMetadata) {
      inputTokens = chunk.usageMetadata.promptTokenCount ?? inputTokens;
      outputTokens = chunk.usageMetadata.candidatesTokenCount ?? outputTokens;
    }
    const parts = chunk.candidates?.[0]?.content?.parts ?? [];
    for (const part of parts) {
      if (typeof part.text === "string" && part.text) {
        text += part.text;
        options.onTextDelta?.(part.text);
      }
      if (part.functionCall?.name) {
        toolCalls.push({
          id: `gemini_call_${toolCalls.length}`,
          name: part.functionCall.name,
          arguments:
            part.functionCall.args && typeof part.functionCall.args === "object"
              ? part.functionCall.args
              : {},
        });
      }
    }
  };

  if (!stream || !response.body) {
    handleCandidateChunk(await response.json());
  } else {
    await consumeSseLines(response.body, (line) => {
      if (!line || line === "[DONE]") return;
      try {
        handleCandidateChunk(JSON.parse(line));
      } catch {
        // Ignore malformed keepalive chunks.
      }
    });
  }

  return { text, toolCalls, inputTokens, outputTokens };
}

export async function callAiChat(
  runtime: ResolvedAiRuntime,
  messages: AiTurnMessage[],
  tools: AiToolDefinition[] = [],
  options: {
    onTextDelta?: (delta: string) => void;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    maxTokens?: number;
  } = {},
): Promise<AiChatResponse> {
  if (runtime.provider === "gemini") {
    return callGeminiChat(runtime, messages, tools, options);
  }
  return callOpenAiCompatibleChat(
    runtime as ResolvedAiRuntime & { provider: "openai" | "openrouter" },
    messages,
    tools,
    options,
  );
}

function decodeDataUrl(dataUrl: string): AiImageResult | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    dataUrl.trim(),
  );
  if (!match) return null;
  return {
    contentType: match[1]!.toLowerCase(),
    bytes: Buffer.from(match[2]!.replace(/\s+/g, ""), "base64"),
  };
}

async function downloadProviderImageUrl(
  url: string,
  fetchImpl: typeof fetch,
): Promise<AiImageResult> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") {
    throw new AppError("Provider returned a non-HTTPS image URL.", 502);
  }
  const res = await fetchImpl(url, {
    signal: AbortSignal.timeout(30000),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new AppError(
      `Failed to download generated image (${res.status}).`,
      502,
    );
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  const contentType =
    res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
  return { bytes, contentType };
}

function openAiImageSize(model: string, aspectRatio: BannerAspectRatio) {
  if (model === "dall-e-3") {
    return aspectRatio === "1:1" ? "1024x1024" : "1792x1024";
  }
  return aspectRatio === "1:1" ? "1024x1024" : "1536x1024";
}

function collectReferenceImages(input: AiImageRequest): AiInlineImage[] {
  const list = [...(input.referenceImages ?? [])];
  if (input.referenceImage) list.unshift(input.referenceImage);
  return list.slice(0, 4);
}

async function generateOpenAiImage(
  runtime: ResolvedAiRuntime,
  input: AiImageRequest,
  fetchImpl: typeof fetch,
): Promise<AiImageResult> {
  const size = openAiImageSize(runtime.model, input.aspectRatio);
  const references = collectReferenceImages(input);
  const useEdit =
    references.length > 0 && runtime.model.startsWith("gpt-image");

  let response: Response;
  if (useEdit) {
    const form = new FormData();
    form.append("model", runtime.model);
    form.append("prompt", input.prompt);
    form.append("size", size);
    const fieldName = references.length > 1 ? "image[]" : "image";
    references.forEach((ref, idx) => {
      form.append(
        fieldName,
        new Blob([new Uint8Array(ref.bytes)], {
          type: ref.contentType,
        }),
        `reference-${idx + 1}.png`,
      );
    });
    response = await fetchImpl(openAiEndpoint("openai", "/images/edits"), {
      method: "POST",
      headers: { Authorization: `Bearer ${runtime.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(90000),
      cache: "no-store",
    });
  } else {
    const body: Record<string, unknown> = {
      model: runtime.model,
      prompt: input.prompt,
      n: 1,
      size,
      ...(runtime.model === "dall-e-3" ? { response_format: "b64_json" } : {}),
    };
    response = await fetchImpl(
      openAiEndpoint("openai", "/images/generations"),
      {
        method: "POST",
        headers: openAiBaseHeaders(runtime),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90000),
        cache: "no-store",
      },
    );
  }

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new AppError(
      providerErrorMessage("openai", response.status, bodyText),
      response.status >= 400 && response.status < 500 ? response.status : 502,
    );
  }

  const data = (await response.json()) as {
    data?: { b64_json?: string; url?: string }[];
  };
  const item = data.data?.[0];
  if (item?.b64_json) {
    return {
      bytes: Buffer.from(item.b64_json, "base64"),
      contentType: "image/png",
    };
  }
  if (item?.url) {
    return downloadProviderImageUrl(item.url, fetchImpl);
  }
  throw new AppError("OpenAI did not return an image.", 502);
}

async function generateGeminiImage(
  runtime: ResolvedAiRuntime,
  input: AiImageRequest,
  fetchImpl: typeof fetch,
): Promise<AiImageResult> {
  if (runtime.model.startsWith("imagen-")) {
    const aspectRatio =
      input.aspectRatio === "21:9" ? "16:9" : input.aspectRatio;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(runtime.model)}:predict`;
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": runtime.apiKey,
      },
      body: JSON.stringify({
        instances: [{ prompt: input.prompt }],
        parameters: { sampleCount: 1, aspectRatio },
      }),
      signal: AbortSignal.timeout(90000),
      cache: "no-store",
    });
    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      throw new AppError(
        providerErrorMessage("gemini", response.status, bodyText),
        response.status >= 400 && response.status < 500 ? response.status : 502,
      );
    }
    const data = (await response.json()) as {
      predictions?: { bytesBase64Encoded?: string; mimeType?: string }[];
    };
    const pred = data.predictions?.[0];
    if (!pred?.bytesBase64Encoded) {
      throw new AppError("Gemini Imagen did not return an image.", 502);
    }
    return {
      bytes: Buffer.from(pred.bytesBase64Encoded, "base64"),
      contentType: pred.mimeType || "image/png",
    };
  }

  const references = collectReferenceImages(input);
  const parts: Record<string, unknown>[] = [{ text: input.prompt }];
  for (const ref of references) {
    parts.push({
      inlineData: {
        mimeType: ref.contentType,
        data: ref.bytes.toString("base64"),
      },
    });
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(runtime.model)}:generateContent`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": runtime.apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseModalities: ["IMAGE", "TEXT"],
        imageConfig: { aspectRatio: input.aspectRatio },
      },
    }),
    signal: AbortSignal.timeout(90000),
    cache: "no-store",
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new AppError(
      providerErrorMessage("gemini", response.status, bodyText),
      response.status >= 400 && response.status < 500 ? response.status : 502,
    );
  }

  const data = (await response.json()) as {
    candidates?: {
      content?: {
        parts?: {
          inlineData?: { data?: string; mimeType?: string };
          inline_data?: { data?: string; mime_type?: string };
        }[];
      };
    }[];
  };
  for (const part of data.candidates?.[0]?.content?.parts ?? []) {
    const dataB64 = part.inlineData?.data ?? part.inline_data?.data;
    if (dataB64) {
      return {
        bytes: Buffer.from(dataB64, "base64"),
        contentType:
          part.inlineData?.mimeType ??
          part.inline_data?.mime_type ??
          "image/png",
      };
    }
  }
  throw new AppError("Gemini did not return an image.", 502);
}

async function generateOpenRouterImage(
  runtime: ResolvedAiRuntime,
  input: AiImageRequest,
  fetchImpl: typeof fetch,
): Promise<AiImageResult> {
  const references = collectReferenceImages(input);
  const content: unknown = references.length
    ? [
        { type: "text", text: input.prompt },
        ...references.map((ref) => ({
          type: "image_url",
          image_url: {
            url: `data:${ref.contentType};base64,${ref.bytes.toString("base64")}`,
          },
        })),
      ]
    : input.prompt;

  const response = await fetchImpl(
    openAiEndpoint("openrouter", "/chat/completions"),
    {
      method: "POST",
      headers: openAiBaseHeaders(runtime),
      body: JSON.stringify({
        model: runtime.model,
        modalities: ["image", "text"],
        image_config: { aspect_ratio: input.aspectRatio },
        messages: [{ role: "user", content }],
      }),
      signal: AbortSignal.timeout(90000),
      cache: "no-store",
    },
  );

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new AppError(
      providerErrorMessage("openrouter", response.status, bodyText),
      response.status >= 400 && response.status < 500 ? response.status : 502,
    );
  }

  const data = (await response.json()) as {
    choices?: {
      message?: {
        images?: { image_url?: { url?: string }; url?: string }[];
        content?:
          | string
          | { type?: string; image_url?: { url?: string }; text?: string }[];
      };
    }[];
  };

  const message = data.choices?.[0]?.message;
  const candidateUrls: string[] = [];
  for (const img of message?.images ?? []) {
    const u = img.image_url?.url || img.url;
    if (u) candidateUrls.push(u);
  }
  if (Array.isArray(message?.content)) {
    for (const part of message.content) {
      if (part.image_url?.url) candidateUrls.push(part.image_url.url);
    }
  } else if (typeof message?.content === "string") {
    const dataMatch = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/i.exec(
      message.content,
    );
    if (dataMatch) candidateUrls.push(dataMatch[0]);
  }

  for (const candidate of candidateUrls) {
    if (candidate.startsWith("data:image/")) {
      const decoded = decodeDataUrl(candidate);
      if (decoded) return decoded;
    }
    if (candidate.startsWith("https://")) {
      return downloadProviderImageUrl(candidate, fetchImpl);
    }
  }
  throw new AppError(
    "OpenRouter did not return an image. Check that your selected image model supports image output.",
    502,
  );
}

export async function generateAiImage(
  runtime: ResolvedAiRuntime,
  input: AiImageRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<AiImageResult> {
  if (runtime.provider === "openai") {
    return generateOpenAiImage(runtime, input, fetchImpl);
  }
  if (runtime.provider === "gemini") {
    return generateGeminiImage(runtime, input, fetchImpl);
  }
  return generateOpenRouterImage(runtime, input, fetchImpl);
}

export async function testAiProviderConnection(
  runtime: ResolvedAiRuntime,
  fetchImpl: typeof fetch = fetch,
) {
  const result = await callAiChat(
    runtime,
    [{ role: "user", content: "Reply with OK." }],
    [],
    { fetchImpl, maxTokens: 16 },
  );
  return {
    ok: true,
    reply: result.text.trim().slice(0, 60) || "OK",
  };
}

export type AiModelOption = { id: string; label: string };

export type AiProviderModelList = {
  chatModels: AiModelOption[];
  imageModels: AiModelOption[];
  source: "live" | "fallback";
};

function priorityVendorRank(id: string): number {
  if (id === "openrouter/auto") return 0;
  if (id.startsWith("anthropic/")) return 1;
  if (id.startsWith("openai/")) return 2;
  if (id.startsWith("google/")) return 3;
  return 4;
}

export async function listAiProviderModels(
  provider: AiProvider,
  apiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AiProviderModelList> {
  if (provider === "openrouter") {
    const headers: Record<string, string> = {};
    if (apiKey?.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;
    const response = await fetchImpl(
      "https://openrouter.ai/api/v1/models?output_modalities=all",
      {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(20000),
        cache: "no-store",
      },
    );
    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      throw new AppError(
        providerErrorMessage("openrouter", response.status, bodyText),
        response.status >= 400 && response.status < 500 ? response.status : 502,
      );
    }
    const payload = (await response.json()) as {
      data?: {
        id?: string;
        name?: string;
        created?: number;
        architecture?: {
          modality?: string;
          output_modalities?: string[];
        };
        supported_parameters?: string[];
      }[];
    };
    const rows = (payload.data ?? []).filter(
      (item): item is NonNullable<typeof item> & { id: string } =>
        typeof item?.id === "string" && item.id.length > 0,
    );

    const sortRows = (list: typeof rows) =>
      [...list].sort((a, b) => {
        const rankDiff = priorityVendorRank(a.id) - priorityVendorRank(b.id);
        if (rankDiff !== 0) return rankDiff;
        const createdDiff = (b.created ?? 0) - (a.created ?? 0);
        if (createdDiff !== 0) return createdDiff;
        return a.id.localeCompare(b.id);
      });

    const chatRows = sortRows(
      rows.filter((item) => {
        const outputs = item.architecture?.output_modalities ?? [];
        const hasText =
          outputs.includes("text") ||
          item.architecture?.modality?.includes("->text") === true ||
          outputs.length === 0;
        const supportsTools =
          item.id === "openrouter/auto" ||
          (item.supported_parameters ?? []).includes("tools");
        return hasText && supportsTools;
      }),
    );

    const imageRows = sortRows(
      rows.filter((item) => {
        const outputs = item.architecture?.output_modalities ?? [];
        return (
          outputs.includes("image") ||
          item.architecture?.modality?.includes("->image") === true
        );
      }),
    );

    const toOption = (item: { id: string; name?: string }): AiModelOption => ({
      id: item.id,
      label:
        item.name && item.name.trim() && item.name.trim() !== item.id
          ? `${item.name.trim()} (${item.id})`
          : item.id,
    });

    return {
      chatModels: chatRows.map(toOption),
      imageModels: imageRows.map(toOption),
      source: "live",
    };
  }

  if (provider === "openai") {
    if (!apiKey?.trim()) {
      return { chatModels: [], imageModels: [], source: "fallback" };
    }
    const response = await fetchImpl(openAiEndpoint("openai", "/models"), {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
      signal: AbortSignal.timeout(20000),
      cache: "no-store",
    });
    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      throw new AppError(
        providerErrorMessage("openai", response.status, bodyText),
        response.status >= 400 && response.status < 500 ? response.status : 502,
      );
    }
    const payload = (await response.json()) as {
      data?: { id?: string; created?: number }[];
    };
    const rows = (payload.data ?? [])
      .filter(
        (item): item is { id: string; created?: number } =>
          typeof item?.id === "string" && item.id.length > 0,
      )
      .sort((a, b) => (b.created ?? 0) - (a.created ?? 0));

    const imageModels = rows
      .filter((item) => /(?:^|-)image|^dall-e/i.test(item.id))
      .map((item) => ({ id: item.id, label: item.id }));

    const chatModels = rows
      .filter(
        (item) =>
          /^(?:gpt-|o[1-9]|chatgpt-)/i.test(item.id) &&
          !/(?:image|audio|realtime|transcribe|tts|embed|moderation|instruct|whisper|sora|search-preview|codex)/i.test(
            item.id,
          ),
      )
      .map((item) => ({ id: item.id, label: item.id }));

    return { chatModels, imageModels, source: "live" };
  }

  if (!apiKey?.trim()) {
    return { chatModels: [], imageModels: [], source: "fallback" };
  }
  const response = await fetchImpl(
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200",
    {
      method: "GET",
      headers: { "x-goog-api-key": apiKey.trim() },
      signal: AbortSignal.timeout(20000),
      cache: "no-store",
    },
  );
  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new AppError(
      providerErrorMessage("gemini", response.status, bodyText),
      response.status >= 400 && response.status < 500 ? response.status : 502,
    );
  }
  const payload = (await response.json()) as {
    models?: {
      name?: string;
      displayName?: string;
      supportedGenerationMethods?: string[];
    }[];
  };
  const rows = (payload.models ?? [])
    .map((item) => ({
      id: (item.name ?? "").replace(/^models\//, ""),
      displayName: item.displayName?.trim() || "",
      methods: item.supportedGenerationMethods ?? [],
    }))
    .filter((item) => Boolean(item.id));

  const toOption = (item: {
    id: string;
    displayName: string;
  }): AiModelOption => ({
    id: item.id,
    label:
      item.displayName && item.displayName !== item.id
        ? `${item.displayName} (${item.id})`
        : item.id,
  });

  const imageModels = rows
    .filter(
      (item) =>
        /(?:image|imagen)/i.test(item.id) &&
        (item.methods.includes("generateContent") ||
          item.methods.includes("predict")),
    )
    .map(toOption);

  const chatModels = rows
    .filter(
      (item) =>
        /^gemini-/i.test(item.id) &&
        item.methods.includes("generateContent") &&
        !/(?:image|imagen|embedding|tts|audio|live|aqa|robotics|computer-use)/i.test(
          item.id,
        ),
    )
    .map(toOption);

  return { chatModels, imageModels, source: "live" };
}
