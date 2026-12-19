import { NextRequest } from "next/server";
import { z } from "zod";
import type { TemplateContent } from "@templatical/types";
import { requireSession } from "@/lib/auth";
import { publicError } from "@/lib/errors";
import { checkOrigin } from "@/lib/security";
import { runAiChatTurn, type AiScope, type AiStreamEvent } from "@/lib/ai/chat";

export const maxDuration = 180;
export const dynamic = "force-dynamic";

const chatBodySchema = z
  .object({
    campaignId: z.string().min(1).max(64).optional(),
    templateId: z.string().min(1).max(64).optional(),
    journeyEmailId: z.string().min(1).max(64).optional(),
    message: z
      .string()
      .trim()
      .min(1, "Enter a message for the AI assistant.")
      .max(40000, "Message is too long (maximum 40,000 characters)."),
    currentContent: z.object({
      settings: z.record(z.string(), z.unknown()),
      blocks: z.array(z.unknown()),
    }),
    referenceImageUrl: z
      .url({ protocol: /^https$/ })
      .max(2048)
      .optional(),
    attachedImages: z
      .array(
        z.object({
          url: z.url({ protocol: /^https$/ }).max(2048),
          filename: z.string().trim().max(120).optional(),
        }),
      )
      .max(6)
      .optional(),
    paletteId: z.string().trim().max(64).optional(),
  })
  .refine(
    (data) =>
      [data.campaignId, data.templateId, data.journeyEmailId].filter(Boolean)
        .length === 1,
    {
      message:
        "Provide exactly one of campaignId, templateId, or journeyEmailId.",
    },
  );

export async function POST(request: NextRequest) {
  try {
    checkOrigin(request);
    const user = await requireSession();
    const raw = await request.json();
    const parsed = chatBodySchema.safeParse(raw);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return Response.json(
        {
          error:
            firstIssue?.message ||
            "Could not process your request. Check your input and try again.",
        },
        { status: 400 },
      );
    }
    const data = parsed.data;
    const scope: AiScope = data.campaignId
      ? { kind: "campaign", id: data.campaignId }
      : data.journeyEmailId
        ? { kind: "journey_email", id: data.journeyEmailId }
        : { kind: "template", id: data.templateId! };

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (event: AiStreamEvent) => {
          try {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
            );
          } catch {
            // Client disconnected.
          }
        };
        try {
          await runAiChatTurn(
            {
              scope,
              userId: user.id,
              message: data.message,
              currentContent: data.currentContent as unknown as TemplateContent,
              referenceImageUrl: data.referenceImageUrl,
              attachedImages: data.attachedImages,
              paletteId: data.paletteId,
            },
            emit,
          );
        } catch (cause) {
          const safe = publicError(cause);
          emit({ type: "error", error: safe.error });
        } finally {
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (cause) {
    const safe = publicError(cause);
    return Response.json({ error: safe.error }, { status: safe.status });
  }
}
