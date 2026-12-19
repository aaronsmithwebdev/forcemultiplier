import { createHmac, timingSafeEqual } from "node:crypto";
import { db } from "./db";
import { normalizedEmail } from "./email";
import { AppError } from "./errors";
import {
  campaignLinkId,
  classifyClickRequest,
  detectAndReclassifyClickBursts,
  hashTrackingIp,
  normalizeIp,
  recomputeRecipientEngagement,
  safeRedirectUrl,
} from "./campaign-tracking";
import { handleJourneyMailgunWebhookEvent } from "./journeys/tracking";

const MAX_AGE_SECONDS = 5 * 60;
const UNSUBSCRIBE_ATTRIBUTION_WINDOW_MS = 30 * 86_400_000;
const PROVIDER_CLICK_DEDUPE_WINDOW_MS = 15_000;

function invalidWebhook(): never {
  throw new AppError("Invalid Mailgun webhook.", 400);
}

export function verifyMailgunWebhook(
  signature: unknown,
  signingKey = process.env.MAILGUN_WEBHOOK_SIGNING_KEY,
  now = Date.now(),
) {
  const key = signingKey?.trim();
  if (!key || key.length < 16)
    throw new AppError("Mailgun webhook signing is not configured.", 503);
  if (!signature || typeof signature !== "object") invalidWebhook();
  const {
    timestamp,
    token,
    signature: provided,
  } = signature as Record<string, unknown>;
  if (
    typeof timestamp !== "string" ||
    !/^\d+$/.test(timestamp) ||
    typeof token !== "string" ||
    !token ||
    token.length > 200 ||
    typeof provided !== "string" ||
    !/^[a-f0-9]{64}$/i.test(provided)
  )
    invalidWebhook();
  const seconds = Number(timestamp);
  if (
    !Number.isSafeInteger(seconds) ||
    Math.abs(Math.floor(now / 1000) - seconds) > MAX_AGE_SECONDS
  )
    invalidWebhook();
  const expected = createHmac("sha256", key)
    .update(`${timestamp}${token}`)
    .digest();
  const supplied = Buffer.from(provided, "hex");
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  )
    invalidWebhook();
  return token;
}

function parseTimestamp(raw: unknown, fallbackMs: number): Date {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const parsed = new Date(ms);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  if (typeof raw === "string" && raw.length <= 50) {
    const numeric = Number(raw);
    if (Number.isFinite(numeric) && numeric > 0) {
      const ms = numeric > 1e12 ? numeric : numeric * 1000;
      const parsed = new Date(ms);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date(fallbackMs);
}

export async function attributeCampaignUnsubscribe(
  email: string,
  occurredAt: Date,
  sendId?: string | null,
) {
  try {
    if (sendId) {
      await db.campaignRecipient.updateMany({
        where: {
          sendId,
          email,
          unsubscribedAt: null,
          status: { not: "suppressed" },
        },
        data: { unsubscribedAt: occurredAt, lastEventAt: occurredAt },
      });
      return;
    }
    const earliest = new Date(
      occurredAt.getTime() - UNSUBSCRIBE_ATTRIBUTION_WINDOW_MS,
    );
    const recent = await db.campaignRecipient.findFirst({
      where: {
        email,
        unsubscribedAt: null,
        status: { not: "suppressed" },
        send: {
          status: "sent",
          finishedAt: { gte: earliest, lte: occurredAt },
        },
      },
      orderBy: { send: { finishedAt: "desc" } },
      select: { sendId: true, email: true },
    });
    if (!recent) return;
    await db.campaignRecipient.update({
      where: { sendId_email: { sendId: recent.sendId, email: recent.email } },
      data: { unsubscribedAt: occurredAt, lastEventAt: occurredAt },
    });
  } catch {
    // Best-effort campaign attribution must never fail a suppression write.
  }
}

function cleanMessageId(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  return raw.trim().slice(0, 200);
}

async function resolveCampaignRecipient(data: any, email: string | null) {
  const userVars =
    data?.["user-variables"] && typeof data["user-variables"] === "object"
      ? (data["user-variables"] as Record<string, unknown>)
      : {};
  const sendId =
    typeof userVars.send_id === "string" && userVars.send_id.trim()
      ? userVars.send_id.trim()
      : null;

  if (sendId && email) {
    const recipient = await db.campaignRecipient.findUnique({
      where: { sendId_email: { sendId, email } },
      select: {
        sendId: true,
        email: true,
        status: true,
        deliveredAt: true,
        bouncedAt: true,
        complainedAt: true,
        proxyOpenedAt: true,
        send: {
          select: {
            id: true,
            campaignId: true,
            subject: true,
            finishedAt: true,
            createdAt: true,
          },
        },
      },
    });
    if (recipient) return { recipient, send: recipient.send };
  }

  const rawMsgId = cleanMessageId(data?.message?.headers?.["message-id"]);
  if (rawMsgId && email) {
    const candidates = [
      rawMsgId,
      rawMsgId.startsWith("<") ? rawMsgId : `<${rawMsgId}>`,
      rawMsgId.replace(/^<|>$/g, ""),
    ];
    const recipient = await db.campaignRecipient.findFirst({
      where: {
        email,
        OR: [
          { providerEmailId: { in: candidates } },
          { messageId: { in: candidates } },
        ],
      },
      select: {
        sendId: true,
        email: true,
        status: true,
        deliveredAt: true,
        bouncedAt: true,
        complainedAt: true,
        proxyOpenedAt: true,
        send: {
          select: {
            id: true,
            campaignId: true,
            subject: true,
            finishedAt: true,
            createdAt: true,
          },
        },
      },
    });
    if (recipient) return { recipient, send: recipient.send };
  }

  return null;
}

async function recordSuppression(input: {
  dedupeKey: string;
  email: string;
  kind: "global_unsubscribe" | "complaint" | "hard_bounce";
  sourceRef: string;
  occurredAt: Date;
  recordedAt: Date;
  campaignId?: string | null;
  subject?: string | null;
  providerMessageId?: string | null;
}) {
  return db.$transaction(async (tx) => {
    const event = await tx.suppressionEvent.createMany({
      data: [
        {
          dedupeKey: input.dedupeKey,
          email: input.email,
          kind: input.kind,
          direction: "mailgun_to_forcemultiplier",
          source: "mailgun",
          sourceRef: input.sourceRef,
          occurredAt: input.occurredAt,
          recordedAt: input.recordedAt,
          campaignId: input.campaignId ?? null,
          subject: input.subject ?? null,
          providerMessageId: input.providerMessageId ?? null,
          processedAt: input.recordedAt,
        },
      ],
      skipDuplicates: true,
    });
    if (!event.count) return false;
    const inserted = await tx.suppression.createMany({
      data: [
        {
          email: input.email,
          kind: input.kind,
          source: "mailgun",
          sourceRef: input.sourceRef,
          occurredAt: input.occurredAt,
        },
      ],
      skipDuplicates: true,
    });
    if (!inserted.count) {
      // Never downgrade a permanent delivery block (hard_bounce/complaint) back to a marketing unsubscribe.
      const upgraded =
        input.kind === "hard_bounce" || input.kind === "complaint"
          ? await tx.suppression.updateMany({
              where: {
                email: input.email,
                kind: { in: ["global_unsubscribe", "marketing_unsubscribe"] },
              },
              data: { kind: input.kind, revision: { increment: 1 } },
            })
          : { count: 0 };
      if (!upgraded.count) {
        await tx.suppression.updateMany({
          where: { email: input.email },
          data: { revision: { increment: 1 } },
        });
      }
    }
    return true;
  });
}

export async function receiveMailgunWebhook(
  payload: string,
  signingKey = process.env.MAILGUN_WEBHOOK_SIGNING_KEY,
  now = Date.now(),
) {
  let body: any;
  try {
    body = JSON.parse(payload);
  } catch {
    throw new AppError("Invalid Mailgun webhook payload.", 400);
  }
  const token = verifyMailgunWebhook(body?.signature, signingKey, now);
  const data = body?.["event-data"];
  if (!data || typeof data !== "object") return { received: true };

  const type = typeof data.event === "string" ? data.event.toLowerCase() : "";
  const eventId =
    typeof data.id === "string" && data.id.trim()
      ? data.id.trim().slice(0, 120)
      : token;
  const email = normalizedEmail(data.recipient);
  const occurredAt = parseTimestamp(data.timestamp, now);
  const recordedAt = new Date(now);
  const messageId = cleanMessageId(data?.message?.headers?.["message-id"]);
  const userVars =
    data?.["user-variables"] && typeof data["user-variables"] === "object"
      ? (data["user-variables"] as Record<string, unknown>)
      : {};
  const journeyDeliveryId =
    typeof userVars.journey_delivery_id === "string" &&
    userVars.journey_delivery_id.trim()
      ? userVars.journey_delivery_id.trim()
      : null;
  const match = journeyDeliveryId
    ? null
    : await resolveCampaignRecipient(data, email);
  const journeyMatch =
    journeyDeliveryId || !match
      ? await handleJourneyMailgunWebhookEvent({
          deliveryId: journeyDeliveryId,
          messageId,
          email,
          type,
          eventId,
          data,
          occurredAt,
        })
      : null;

  if (type === "unsubscribed") {
    if (!email) throw new AppError("Invalid Mailgun unsubscribe event.", 400);
    const suppressed = await recordSuppression({
      dedupeKey: `mailgun:unsub:${eventId}`,
      email,
      kind: "global_unsubscribe",
      sourceRef: eventId,
      occurredAt,
      recordedAt,
      campaignId: match?.send.campaignId,
      subject: match?.send.subject ?? journeyMatch?.delivery.subject,
      providerMessageId: messageId,
    });
    if (suppressed && !journeyMatch) {
      await attributeCampaignUnsubscribe(email, occurredAt, match?.send.id);
    }
    return { received: true, suppressed, type };
  }

  if (type === "complained") {
    if (match) {
      await db.campaignRecipient.update({
        where: {
          sendId_email: {
            sendId: match.send.id,
            email: match.recipient.email,
          },
        },
        data: {
          status: "complained",
          ...(match.recipient.complainedAt ? {} : { complainedAt: occurredAt }),
          ...(messageId ? { messageId } : {}),
          lastEventAt: occurredAt,
        },
      });
    }
    let suppressed = false;
    if (email) {
      suppressed = await recordSuppression({
        dedupeKey: `mailgun:complaint:${eventId}`,
        email,
        kind: "complaint",
        sourceRef: eventId,
        occurredAt,
        recordedAt,
        campaignId: match?.send.campaignId,
        subject: match?.send.subject ?? journeyMatch?.delivery.subject,
        providerMessageId: messageId,
      });
    }
    return {
      received: true,
      matched: Boolean(match || journeyMatch),
      suppressed,
      type,
    };
  }

  if (type === "failed") {
    const severity =
      typeof data.severity === "string" ? data.severity.toLowerCase() : "";
    const reason =
      typeof data.reason === "string" ? data.reason.toLowerCase() : "";
    const deliveryStatus =
      data["delivery-status"] && typeof data["delivery-status"] === "object"
        ? data["delivery-status"]
        : {};
    const detail =
      typeof deliveryStatus.message === "string" && deliveryStatus.message
        ? deliveryStatus.message.slice(0, 300)
        : typeof deliveryStatus.description === "string" &&
            deliveryStatus.description
          ? deliveryStatus.description.slice(0, 300)
          : reason
            ? reason.slice(0, 120)
            : null;

    if (severity === "temporary") {
      if (match) {
        await db.campaignRecipient.update({
          where: {
            sendId_email: {
              sendId: match.send.id,
              email: match.recipient.email,
            },
          },
          data: {
            ...(match.recipient.status === "submitted"
              ? { status: "delayed" }
              : {}),
            lastEventAt: occurredAt,
          },
        });
      }
      return { received: true, matched: Boolean(match), type: "delayed" };
    }

    // Permanent failure (bounce or suppression)
    const isHardBounce =
      severity === "permanent" &&
      (!reason ||
        reason === "bounce" ||
        reason === "suppress-bounce" ||
        reason === "old");
    if (match) {
      await db.campaignRecipient.update({
        where: {
          sendId_email: {
            sendId: match.send.id,
            email: match.recipient.email,
          },
        },
        data: {
          status: "bounced",
          ...(match.recipient.bouncedAt ? {} : { bouncedAt: occurredAt }),
          bounceType:
            reason === "suppress-unsubscribe"
              ? "Suppressed"
              : reason === "suppress-complaint"
                ? "Complaint"
                : "Permanent",
          ...(detail ? { bounceDetail: detail } : {}),
          ...(messageId ? { messageId } : {}),
          lastEventAt: occurredAt,
        },
      });
    }
    let suppressed = false;
    if (email) {
      const suppressionKind = isHardBounce
        ? "hard_bounce"
        : reason === "suppress-complaint"
          ? "complaint"
          : reason === "suppress-unsubscribe"
            ? "global_unsubscribe"
            : null;
      if (suppressionKind) {
        suppressed = await recordSuppression({
          dedupeKey: `mailgun:fail:${suppressionKind}:${eventId}`,
          email,
          kind: suppressionKind,
          sourceRef: eventId,
          occurredAt,
          recordedAt,
          campaignId: match?.send.campaignId,
          subject: match?.send.subject ?? journeyMatch?.delivery.subject,
          providerMessageId: messageId,
        });
      }
    }
    return {
      received: true,
      matched: Boolean(match || journeyMatch),
      suppressed,
      type,
    };
  }

  if (journeyMatch?.handled) {
    return { received: true, matched: true, type };
  }

  if (!match) return { received: true, matched: false };
  const { recipient, send } = match;

  if (type === "delivered") {
    const canAdvanceStatus = !["bounced", "complained"].includes(
      recipient.status,
    );
    await db.campaignRecipient.update({
      where: { sendId_email: { sendId: send.id, email: recipient.email } },
      data: {
        ...(canAdvanceStatus ? { status: "delivered" } : {}),
        ...(recipient.deliveredAt ? {} : { deliveredAt: occurredAt }),
        ...(messageId ? { messageId } : {}),
        lastEventAt: occurredAt,
      },
    });
    return { received: true, matched: true, type };
  }

  if (type === "opened") {
    const created = await db.campaignTrackingEvent.createMany({
      data: [
        {
          sendId: send.id,
          email: recipient.email,
          kind: "open",
          source: "mailgun_webhook",
          classification: "unverified_provider",
          reason: "resend_open_no_ua",
          dedupeKey: `mailgun:open:${eventId}`,
          occurredAt,
        },
      ],
      skipDuplicates: true,
    });
    if (created.count) {
      await recomputeRecipientEngagement(send.id, recipient.email);
    }
    return { received: true, matched: true, type };
  }

  if (type === "clicked") {
    const rawLink = typeof data.url === "string" ? data.url : null;
    const validUrl = safeRedirectUrl(rawLink);
    if (
      !validUrl ||
      validUrl.includes("/api/t/c/") ||
      validUrl.includes("/manage-email-preferences")
    ) {
      return { received: true, matched: true, type, skipped: true };
    }
    const linkId = campaignLinkId(send.id, validUrl);
    const existingLink = await db.campaignLink.findFirst({
      where: { sendId: send.id, url: validUrl },
      select: { id: true },
    });
    const resolvedLinkId = existingLink?.id ?? linkId;
    if (!existingLink) {
      const maxPos = await db.campaignLink.count({
        where: { sendId: send.id },
      });
      await db.campaignLink.createMany({
        data: [
          {
            id: resolvedLinkId,
            sendId: send.id,
            position: maxPos + 1,
            url: validUrl,
            label: new URL(validUrl).hostname,
          },
        ],
        skipDuplicates: true,
      });
    }

    const recentFirstParty = await db.campaignTrackingEvent.findFirst({
      where: {
        sendId: send.id,
        email: recipient.email,
        linkId: resolvedLinkId,
        kind: "click",
        source: "first_party",
        occurredAt: {
          gte: new Date(occurredAt.getTime() - PROVIDER_CLICK_DEDUPE_WINDOW_MS),
          lte: new Date(occurredAt.getTime() + PROVIDER_CLICK_DEDUPE_WINDOW_MS),
        },
      },
      select: { id: true },
    });
    if (recentFirstParty) {
      return { received: true, matched: true, type, deduplicated: true };
    }

    const userAgent =
      typeof data["client-info"]?.["user-agent"] === "string"
        ? data["client-info"]["user-agent"]
        : "";
    const ip = normalizeIp(typeof data.ip === "string" ? data.ip : null);
    const ipHash = hashTrackingIp(ip);
    const verdict = classifyClickRequest({
      method: "GET",
      userAgent,
      ip,
      headers: new Headers(),
      sentAt: send.finishedAt ?? send.createdAt,
      deliveredAt: recipient.deliveredAt,
      occurredAt,
    });

    const created = await db.campaignTrackingEvent.createMany({
      data: [
        {
          sendId: send.id,
          email: recipient.email,
          linkId: resolvedLinkId,
          kind: "click",
          source: "mailgun_webhook",
          classification: verdict.classification,
          reason: verdict.reason,
          userAgent: userAgent.slice(0, 500) || null,
          ipHash,
          ipPrefix: verdict.ipPrefix,
          dedupeKey: `mailgun:click:${eventId}`,
          occurredAt,
        },
      ],
      skipDuplicates: true,
    });
    if (created.count) {
      const affected =
        verdict.classification === "human"
          ? await detectAndReclassifyClickBursts(
              send.id,
              recipient.email,
              ipHash,
              occurredAt,
            )
          : [recipient.email];
      await Promise.all(
        affected.map((addr) => recomputeRecipientEngagement(send.id, addr)),
      );
    }
    return { received: true, matched: true, type };
  }

  return { received: true };
}
