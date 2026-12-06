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

const MAX_AGE_SECONDS = 5 * 60;
const UNSUBSCRIBE_ATTRIBUTION_WINDOW_MS = 30 * 86_400_000;
const RESEND_CLICK_DEDUPE_WINDOW_MS = 15_000;

function invalidWebhook(): never {
  throw new AppError("Invalid Resend webhook.", 400);
}

function verify(
  payload: string,
  headers: Headers,
  secret = process.env.RESEND_WEBHOOK_SECRET,
  now = Date.now(),
) {
  if (!secret?.startsWith("whsec_"))
    throw new AppError("Resend webhook signing is not configured.", 503);
  const id = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signatures = headers.get("svix-signature");
  if (!id || !timestamp || !signatures || !/^\d+$/.test(timestamp))
    invalidWebhook();
  const seconds = Number(timestamp);
  if (
    !Number.isSafeInteger(seconds) ||
    Math.abs(Math.floor(now / 1000) - seconds) > MAX_AGE_SECONDS
  )
    invalidWebhook();
  const encodedKey = secret.slice(6);
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(encodedKey)) invalidWebhook();
  const key = Buffer.from(encodedKey, "base64");
  if (key.length < 16) invalidWebhook();
  const expected = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${payload}`)
    .digest();
  const valid = signatures.split(" ").some((item) => {
    const [version, value] = item.split(",", 2);
    if (version !== "v1" || !value) return false;
    const supplied = Buffer.from(value, "base64");
    return (
      supplied.length === expected.length && timingSafeEqual(supplied, expected)
    );
  });
  if (!valid) invalidWebhook();
  return id;
}

function parseTimestamp(raw: unknown, fallbackMs: number): Date {
  if (typeof raw === "string" && raw.length <= 50) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date(fallbackMs);
}

export async function attributeCampaignUnsubscribe(
  email: string,
  occurredAt: Date,
) {
  try {
    const earliest = new Date(
      occurredAt.getTime() - UNSUBSCRIBE_ATTRIBUTION_WINDOW_MS,
    );
    const recent = await db.campaignRecipient.findFirst({
      where: {
        email,
        unsubscribedAt: null,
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

async function resolveCampaignRecipient(data: any) {
  const broadcastId =
    typeof data?.broadcast_id === "string" && data.broadcast_id
      ? data.broadcast_id
      : null;
  const emailId =
    typeof data?.email_id === "string" && data.email_id ? data.email_id : null;
  const rawTo = Array.isArray(data?.to) ? data.to[0] : data?.to;
  const toEmail = typeof rawTo === "string" ? normalizedEmail(rawTo) : null;

  if (broadcastId && toEmail) {
    const send = await db.campaignSend.findUnique({
      where: { broadcastId },
      select: { id: true, finishedAt: true, createdAt: true },
    });
    if (!send) return null;
    const recipient = await db.campaignRecipient.findUnique({
      where: { sendId_email: { sendId: send.id, email: toEmail } },
      select: {
        sendId: true,
        email: true,
        status: true,
        deliveredAt: true,
        bouncedAt: true,
        complainedAt: true,
        proxyOpenedAt: true,
      },
    });
    if (!recipient) return null;
    return { recipient, send };
  }

  if (emailId) {
    const recipient = await db.campaignRecipient.findFirst({
      where: { providerEmailId: emailId },
      select: {
        sendId: true,
        email: true,
        status: true,
        deliveredAt: true,
        bouncedAt: true,
        complainedAt: true,
        proxyOpenedAt: true,
        send: { select: { id: true, finishedAt: true, createdAt: true } },
      },
    });
    if (!recipient) return null;
    return { recipient, send: recipient.send };
  }

  return null;
}

async function handleEmailEvent(
  webhookId: string,
  type: string,
  event: any,
  now: number,
) {
  const data = event?.data;
  if (!data || typeof data !== "object") return { received: true };
  const match = await resolveCampaignRecipient(data);
  if (!match) return { received: true, matched: false };

  const { recipient, send } = match;
  const occurredAt = parseTimestamp(
    data?.click?.timestamp ?? event?.created_at ?? data?.created_at,
    now,
  );
  const emailId =
    typeof data?.email_id === "string" && data.email_id
      ? data.email_id.slice(0, 120)
      : undefined;
  const messageId =
    typeof data?.message_id === "string" && data.message_id
      ? data.message_id.slice(0, 200)
      : undefined;

  if (type === "email.sent") {
    await db.campaignRecipient.update({
      where: { sendId_email: { sendId: send.id, email: recipient.email } },
      data: {
        ...(recipient.status === "selected" ? { status: "submitted" } : {}),
        ...(emailId ? { providerEmailId: emailId } : {}),
        ...(messageId ? { messageId } : {}),
        lastEventAt: occurredAt,
      },
    });
    return { received: true, matched: true, type };
  }

  if (type === "email.delivered") {
    const canAdvanceStatus = !["bounced", "complained"].includes(
      recipient.status,
    );
    await db.campaignRecipient.update({
      where: { sendId_email: { sendId: send.id, email: recipient.email } },
      data: {
        ...(canAdvanceStatus ? { status: "delivered" } : {}),
        ...(recipient.deliveredAt ? {} : { deliveredAt: occurredAt }),
        ...(emailId ? { providerEmailId: emailId } : {}),
        ...(messageId ? { messageId } : {}),
        lastEventAt: occurredAt,
      },
    });
    return { received: true, matched: true, type };
  }

  if (type === "email.delivery_delayed") {
    await db.campaignRecipient.update({
      where: { sendId_email: { sendId: send.id, email: recipient.email } },
      data: {
        ...(recipient.status === "submitted" ? { status: "delayed" } : {}),
        lastEventAt: occurredAt,
      },
    });
    return { received: true, matched: true, type };
  }

  if (type === "email.bounced") {
    const bounceType =
      typeof data?.bounce?.type === "string"
        ? data.bounce.type.slice(0, 50)
        : "Permanent";
    const bounceDetail =
      typeof data?.bounce?.message === "string"
        ? data.bounce.message.slice(0, 300)
        : typeof data?.bounce?.subType === "string"
          ? data.bounce.subType.slice(0, 120)
          : null;
    await db.campaignRecipient.update({
      where: { sendId_email: { sendId: send.id, email: recipient.email } },
      data: {
        status: "bounced",
        ...(recipient.bouncedAt ? {} : { bouncedAt: occurredAt }),
        bounceType,
        ...(bounceDetail ? { bounceDetail } : {}),
        ...(emailId ? { providerEmailId: emailId } : {}),
        lastEventAt: occurredAt,
      },
    });
    return { received: true, matched: true, type };
  }

  if (type === "email.complained") {
    await db.campaignRecipient.update({
      where: { sendId_email: { sendId: send.id, email: recipient.email } },
      data: {
        status: "complained",
        ...(recipient.complainedAt ? {} : { complainedAt: occurredAt }),
        ...(emailId ? { providerEmailId: emailId } : {}),
        lastEventAt: occurredAt,
      },
    });
    return { received: true, matched: true, type };
  }

  if (type === "email.opened") {
    // Resend's email.opened webhook omits User-Agent and IP, so it cannot be verified
    // against Apple MPP pre-fetches. Record it as unverified_provider so it never
    // inflates Verified Human Opens.
    const created = await db.campaignTrackingEvent.createMany({
      data: [
        {
          sendId: send.id,
          email: recipient.email,
          kind: "open",
          source: "resend_webhook",
          classification: "unverified_provider",
          reason: "resend_open_no_ua",
          dedupeKey: `resend:open:${webhookId}`,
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

  if (type === "email.clicked") {
    const rawLink =
      typeof data?.click?.link === "string" ? data.click.link : null;
    const validUrl = safeRedirectUrl(rawLink);
    // Ignore clicks on our own tracking redirector (first-party already logs those directly)
    // or preference management links.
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
    let resolvedLinkId = existingLink?.id ?? linkId;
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

    // Deduplicate against first-party click already recorded within ±15s.
    const recentFirstParty = await db.campaignTrackingEvent.findFirst({
      where: {
        sendId: send.id,
        email: recipient.email,
        linkId: resolvedLinkId,
        kind: "click",
        source: "first_party",
        occurredAt: {
          gte: new Date(occurredAt.getTime() - RESEND_CLICK_DEDUPE_WINDOW_MS),
          lte: new Date(occurredAt.getTime() + RESEND_CLICK_DEDUPE_WINDOW_MS),
        },
      },
      select: { id: true },
    });
    if (recentFirstParty) {
      return { received: true, matched: true, type, deduplicated: true };
    }

    const userAgent =
      typeof data?.click?.userAgent === "string" ? data.click.userAgent : "";
    const ip = normalizeIp(
      typeof data?.click?.ipAddress === "string" ? data.click.ipAddress : null,
    );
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
          source: "resend_webhook",
          classification: verdict.classification,
          reason: verdict.reason,
          userAgent: userAgent.slice(0, 500) || null,
          ipHash,
          ipPrefix: verdict.ipPrefix,
          dedupeKey: `resend:click:${webhookId}`,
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
        affected.map((email) => recomputeRecipientEngagement(send.id, email)),
      );
    }
    return { received: true, matched: true, type };
  }

  return { received: true };
}

const CAMPAIGN_EMAIL_EVENTS = new Set([
  "email.sent",
  "email.delivered",
  "email.delivery_delayed",
  "email.bounced",
  "email.complained",
  "email.opened",
  "email.clicked",
]);

export async function receiveResendWebhook(
  payload: string,
  headers: Headers,
  secret = process.env.RESEND_WEBHOOK_SECRET,
  now = Date.now(),
) {
  const webhookId = verify(payload, headers, secret, now);
  let event: any;
  try {
    event = JSON.parse(payload);
  } catch {
    throw new AppError("Invalid Resend webhook payload.", 400);
  }
  if (
    typeof event?.type === "string" &&
    CAMPAIGN_EMAIL_EVENTS.has(event.type)
  ) {
    return handleEmailEvent(webhookId, event.type, event, now);
  }
  if (event?.type !== "contact.updated") return { received: true };
  const contact = event.data;
  const email = normalizedEmail(contact?.email);
  const occurredAt = new Date(contact?.updated_at ?? "");
  if (
    typeof contact?.id !== "string" ||
    !contact.id ||
    contact.id.length > 100 ||
    !email ||
    typeof contact?.unsubscribed !== "boolean" ||
    typeof contact?.updated_at !== "string" ||
    contact.updated_at.length > 50 ||
    Number.isNaN(occurredAt.getTime())
  )
    throw new AppError("Invalid Resend contact update.", 400);
  if (!contact.unsubscribed) return { received: true };
  const recordedAt = new Date(now);
  const suppressed = await db.$transaction(async (tx) => {
    const event = await tx.suppressionEvent.createMany({
      data: [
        {
          dedupeKey: `resend:${webhookId}`,
          email,
          direction: "resend_to_forcemultiplier",
          source: "resend",
          sourceRef: contact.id,
          occurredAt,
          recordedAt,
          processedAt: recordedAt,
        },
      ],
      skipDuplicates: true,
    });
    // A retried delivery of an already-recorded webhook is not a new opt-out.
    if (!event.count) return false;
    await tx.suppression.upsert({
      where: { email },
      create: { email, source: "resend", sourceRef: contact.id, occurredAt },
      update: { revision: { increment: 1 } },
    });
    return true;
  });
  if (suppressed) {
    await attributeCampaignUnsubscribe(email, occurredAt);
  }
  return { received: true, suppressed };
}
