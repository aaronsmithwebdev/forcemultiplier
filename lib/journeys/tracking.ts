import { createHash } from "node:crypto";
import { parse, serialize } from "parse5";
import { db } from "../db";
import { appUrl } from "../security";
import {
  classifyClickRequest,
  classifyOpenRequest,
  getAppleRelayCidrs,
  hashTrackingIp,
  normalizeIp,
  safeRedirectUrl,
  type RequestMeta,
  type TrackedLinkDefinition,
} from "../campaign-tracking";

const DYNAMIC_FUNRAISIN_URL_PATTERN =
  /^(?:%recipient\.FunraisinFundraisingUrl%|\{\{\s*contact\.FunraisinFundraisingUrl(?:\s*\|[^}]*)?\s*\}\})$/i;

type AstNode = {
  nodeName: string;
  tagName?: string;
  namespaceURI?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: AstNode[];
  value?: string;
  parentNode?: AstNode;
};

function extractNodeText(node: AstNode): string {
  if (node.nodeName === "#text") return node.value ?? "";
  let out = "";
  for (const child of node.childNodes ?? []) out += extractNodeText(child);
  return out.replace(/\s+/g, " ").trim();
}

function defaultLabelForUrl(url: string, dynamicField: string | null) {
  if (dynamicField === "FunraisinFundraisingUrl")
    return "Personal fundraising page";
  try {
    const parsed = new URL(url);
    return parsed.pathname && parsed.pathname !== "/"
      ? `${parsed.hostname}${parsed.pathname}`.slice(0, 120)
      : parsed.hostname;
  } catch {
    return url.slice(0, 120);
  }
}

export function journeyLinkId(versionId: string, stepId: string, url: string) {
  return createHash("sha256")
    .update(`fm-jlink-v1:${versionId}:${stepId}:${url}`)
    .digest()
    .subarray(0, 10)
    .toString("base64url");
}

export function instrumentJourneyHtml(
  html: string,
  versionId: string,
  stepId: string,
  deliveryId: string,
  trackingKey: string,
): { html: string; links: TrackedLinkDefinition[] } {
  const origin = appUrl();
  const doc = parse(html);
  const parsedDoc = doc as unknown as AstNode;
  const byUrl = new Map<string, TrackedLinkDefinition>();
  const links: TrackedLinkDefinition[] = [];
  let position = 0;
  let bodyNode: AstNode | null = null;

  const visit = (node: AstNode) => {
    if (node.tagName === "body" && !bodyNode) bodyNode = node;
    if (node.tagName === "a" && Array.isArray(node.attrs)) {
      const hrefAttr = node.attrs.find(
        (attr) => attr.name.toLowerCase() === "href",
      );
      if (hrefAttr) {
        const rawHref = hrefAttr.value.trim();
        let trackedUrl: string | null = null;
        let dynamicField: string | null = null;

        if (DYNAMIC_FUNRAISIN_URL_PATTERN.test(rawHref)) {
          trackedUrl = "{{contact.FunraisinFundraisingUrl}}";
          dynamicField = "FunraisinFundraisingUrl";
        } else if (
          rawHref &&
          !rawHref.includes("{{") &&
          !rawHref.includes("%recipient.") &&
          !rawHref.startsWith(`${origin}/manage-email-preferences`) &&
          !rawHref.startsWith(`${origin}/api/t/`)
        ) {
          trackedUrl = safeRedirectUrl(rawHref);
        }

        if (trackedUrl) {
          const textLabel = extractNodeText(node).slice(0, 140);
          let entry = byUrl.get(trackedUrl);
          if (!entry) {
            position += 1;
            entry = {
              id: journeyLinkId(versionId, stepId, trackedUrl),
              position,
              url: trackedUrl,
              label: textLabel || defaultLabelForUrl(trackedUrl, dynamicField),
              dynamicField,
            };
            byUrl.set(trackedUrl, entry);
            links.push(entry);
          } else if (
            textLabel &&
            entry.label === defaultLabelForUrl(trackedUrl, dynamicField)
          ) {
            entry.label = textLabel;
          }
          hrefAttr.value = `${origin}/api/t/jc/${encodeURIComponent(deliveryId)}/${encodeURIComponent(entry.id)}/${encodeURIComponent(trackingKey)}`;
        }
      }
    }
    for (const child of node.childNodes ?? []) visit(child);
  };

  visit(parsedDoc);

  const pixelSrc = `${origin}/api/t/jo/${encodeURIComponent(deliveryId)}/${encodeURIComponent(trackingKey)}.gif`;
  const pixelNode: AstNode = {
    nodeName: "img",
    tagName: "img",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    attrs: [
      { name: "src", value: pixelSrc },
      { name: "alt", value: "" },
      { name: "width", value: "1" },
      { name: "height", value: "1" },
      { name: "border", value: "0" },
      {
        name: "style",
        value:
          "display:block;width:1px;height:1px;border:0;margin:0;padding:0;overflow:hidden;",
      },
    ],
    childNodes: [],
  };

  const targetParent = bodyNode ?? parsedDoc;
  if (!targetParent.childNodes) targetParent.childNodes = [];
  pixelNode.parentNode = targetParent;
  targetParent.childNodes.push(pixelNode);

  return {
    html: serialize(doc),
    links,
  };
}

export async function persistJourneyLinks(
  versionId: string,
  stepId: string,
  links: readonly TrackedLinkDefinition[],
) {
  if (!links.length) return;
  await db.journeyLink.createMany({
    data: links.map((link) => ({
      id: link.id,
      versionId,
      stepId,
      position: link.position,
      url: link.url,
      label: link.label,
      dynamicField: link.dynamicField,
    })),
    skipDuplicates: true,
  });
}

export async function recomputeJourneyDeliveryEngagement(deliveryId: string) {
  const events = await db.journeyTrackingEvent.findMany({
    where: { deliveryId },
    orderBy: { occurredAt: "asc" },
    select: { kind: true, classification: true, occurredAt: true },
  });

  let humanPixelOpenedAt: Date | null = null;
  let openCount = 0;
  let proxyOpenedAt: Date | null = null;
  let proxyOpenCount = 0;
  let clickedAt: Date | null = null;
  let clickCount = 0;
  let botClickedAt: Date | null = null;
  let botClickCount = 0;
  let lastEventAt: Date | null = null;

  for (const event of events) {
    if (!lastEventAt || event.occurredAt > lastEventAt)
      lastEventAt = event.occurredAt;
    if (event.kind === "open") {
      if (event.classification === "human") {
        if (!humanPixelOpenedAt) humanPixelOpenedAt = event.occurredAt;
        openCount += 1;
      } else {
        if (!proxyOpenedAt) proxyOpenedAt = event.occurredAt;
        proxyOpenCount += 1;
      }
    } else if (event.kind === "click") {
      if (event.classification === "human") {
        if (!clickedAt) clickedAt = event.occurredAt;
        clickCount += 1;
      } else {
        if (!botClickedAt) botClickedAt = event.occurredAt;
        botClickCount += 1;
      }
    }
  }

  const openedAt = humanPixelOpenedAt ?? clickedAt;
  const openSource = humanPixelOpenedAt
    ? "pixel"
    : clickedAt
      ? "inferred_click"
      : null;

  await db.journeyDelivery.update({
    where: { id: deliveryId },
    data: {
      openedAt,
      openSource,
      openCount,
      proxyOpenedAt,
      proxyOpenCount,
      clickedAt,
      clickCount,
      botClickedAt,
      botClickCount,
      ...(lastEventAt ? { lastEventAt } : {}),
    },
  });
}

export async function recordJourneyOpen(
  deliveryId: string,
  rawKey: string,
  meta: RequestMeta,
) {
  const trackingKey = rawKey.replace(/\.gif$/i, "");
  if (!deliveryId || !trackingKey) return false;
  const delivery = await db.journeyDelivery.findUnique({
    where: { id: deliveryId },
    select: {
      id: true,
      trackingKey: true,
      sentAt: true,
      deliveredAt: true,
      createdAt: true,
    },
  });
  if (!delivery || delivery.trackingKey !== trackingKey) return false;

  const occurredAt = meta.occurredAt ?? new Date();
  const appleRelayCidrs = await getAppleRelayCidrs();
  const verdict = classifyOpenRequest({
    method: meta.method,
    userAgent: meta.userAgent,
    ip: meta.ip,
    headers: meta.headers,
    sentAt: delivery.sentAt ?? delivery.createdAt,
    deliveredAt: delivery.deliveredAt,
    occurredAt,
    appleRelayCidrs,
  });

  await db.journeyTrackingEvent.create({
    data: {
      deliveryId: delivery.id,
      kind: "open",
      source: "first_party",
      classification: verdict.classification,
      reason: verdict.reason,
      userAgent: meta.userAgent.slice(0, 500) || null,
      ipHash: hashTrackingIp(normalizeIp(meta.ip)),
      ipPrefix: verdict.ipPrefix,
      occurredAt,
    },
  });
  await recomputeJourneyDeliveryEngagement(delivery.id);
  return true;
}

export async function resolveAndRecordJourneyClick(
  deliveryId: string,
  linkId: string,
  trackingKey: string,
  meta: RequestMeta,
): Promise<{ redirectUrl: string } | null> {
  if (!deliveryId || !linkId || !trackingKey) return null;
  const [delivery, link] = await Promise.all([
    db.journeyDelivery.findUnique({
      where: { id: deliveryId },
      select: {
        id: true,
        enrollmentId: true,
        stepId: true,
        trackingKey: true,
        sentAt: true,
        deliveredAt: true,
        createdAt: true,
        enrollment: {
          select: { context: true, version: { select: { goal: true } } },
        },
      },
    }),
    db.journeyLink.findUnique({
      where: { id: linkId },
      select: { id: true, url: true, dynamicField: true },
    }),
  ]);
  if (!delivery || !link) return null;

  let targetUrl = link.url;
  if (link.dynamicField) {
    const ctx =
      delivery.enrollment.context &&
      typeof delivery.enrollment.context === "object"
        ? (delivery.enrollment.context as Record<string, unknown>)
        : {};
    const dynamicValue = ctx[link.dynamicField];
    targetUrl = typeof dynamicValue === "string" ? dynamicValue : "";
  }
  const safeTarget = safeRedirectUrl(targetUrl);
  if (!safeTarget) return null;

  if (delivery.trackingKey === trackingKey) {
    const occurredAt = meta.occurredAt ?? new Date();
    const verdict = classifyClickRequest({
      method: meta.method,
      userAgent: meta.userAgent,
      ip: meta.ip,
      headers: meta.headers,
      sentAt: delivery.sentAt ?? delivery.createdAt,
      deliveredAt: delivery.deliveredAt,
      occurredAt,
    });
    try {
      await db.journeyTrackingEvent.create({
        data: {
          deliveryId: delivery.id,
          linkId: link.id,
          kind: "click",
          source: "first_party",
          classification: verdict.classification,
          reason: verdict.reason,
          userAgent: meta.userAgent.slice(0, 500) || null,
          ipHash: hashTrackingIp(normalizeIp(meta.ip)),
          ipPrefix: verdict.ipPrefix,
          occurredAt,
        },
      });
      await recomputeJourneyDeliveryEngagement(delivery.id);

      // Mark goal achieved if the journey goal is an email click on this step (or any step).
      if (verdict.classification === "human") {
        const goal = delivery.enrollment.version.goal as
          { type?: string; stepId?: string | null } | null | undefined;
        if (
          goal?.type === "email_click" &&
          (!goal.stepId || goal.stepId === delivery.stepId)
        ) {
          await db.journeyEnrollment.updateMany({
            where: { id: delivery.enrollmentId, goalAchievedAt: null },
            data: { goalAchievedAt: occurredAt },
          });
        }
      }
    } catch {
      // Never block redirect if logging fails.
    }
  }

  return { redirectUrl: safeTarget };
}

export async function handleJourneyMailgunWebhookEvent(input: {
  deliveryId: string | null;
  messageId?: string;
  email: string | null;
  type: string;
  eventId: string;
  data: any;
  occurredAt: Date;
}) {
  let delivery: {
    id: string;
    journeyId: string;
    versionId: string;
    enrollmentId: string;
    stepId: string;
    toAddress: string;
    subject: string;
    status: string;
    sentAt: Date | null;
    deliveredAt: Date | null;
    bouncedAt: Date | null;
    complainedAt: Date | null;
    unsubscribedAt: Date | null;
    createdAt: Date;
  } | null = null;

  if (input.deliveryId) {
    delivery = await db.journeyDelivery.findUnique({
      where: { id: input.deliveryId },
      select: {
        id: true,
        journeyId: true,
        versionId: true,
        enrollmentId: true,
        stepId: true,
        toAddress: true,
        subject: true,
        status: true,
        sentAt: true,
        deliveredAt: true,
        bouncedAt: true,
        complainedAt: true,
        unsubscribedAt: true,
        createdAt: true,
      },
    });
  } else if (input.messageId && input.email) {
    const candidates = [
      input.messageId,
      input.messageId.startsWith("<")
        ? input.messageId
        : `<${input.messageId}>`,
      input.messageId.replace(/^<|>$/g, ""),
    ];
    delivery = await db.journeyDelivery.findFirst({
      where: {
        toAddress: input.email,
        OR: [
          { providerMessageId: { in: candidates } },
          { messageId: { in: candidates } },
        ],
      },
      select: {
        id: true,
        journeyId: true,
        versionId: true,
        enrollmentId: true,
        stepId: true,
        toAddress: true,
        subject: true,
        status: true,
        sentAt: true,
        deliveredAt: true,
        bouncedAt: true,
        complainedAt: true,
        unsubscribedAt: true,
        createdAt: true,
      },
    });
  }

  if (!delivery) return null;

  const { type, occurredAt, messageId, eventId, data } = input;

  if (type === "delivered") {
    const canAdvance = !["bounced", "complained"].includes(delivery.status);
    await db.journeyDelivery.update({
      where: { id: delivery.id },
      data: {
        ...(canAdvance ? { status: "delivered" } : {}),
        ...(delivery.deliveredAt ? {} : { deliveredAt: occurredAt }),
        ...(messageId ? { messageId } : {}),
        lastEventAt: occurredAt,
      },
    });
    return { delivery, handled: true };
  }

  if (type === "unsubscribed") {
    await db.journeyDelivery.update({
      where: { id: delivery.id },
      data: {
        ...(delivery.unsubscribedAt ? {} : { unsubscribedAt: occurredAt }),
        lastEventAt: occurredAt,
      },
    });
    await exitEnrollmentFromWebhook(
      delivery.enrollmentId,
      delivery.journeyId,
      delivery.versionId,
      delivery.stepId,
      "Unsubscribed",
      occurredAt,
    );
    return { delivery, handled: true };
  }

  if (type === "complained") {
    await db.journeyDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "complained",
        ...(delivery.complainedAt ? {} : { complainedAt: occurredAt }),
        ...(messageId ? { messageId } : {}),
        lastEventAt: occurredAt,
      },
    });
    await exitEnrollmentFromWebhook(
      delivery.enrollmentId,
      delivery.journeyId,
      delivery.versionId,
      delivery.stepId,
      "Spam complaint",
      occurredAt,
    );
    return { delivery, handled: true };
  }

  if (type === "failed") {
    const severity =
      typeof data?.severity === "string" ? data.severity.toLowerCase() : "";
    if (severity === "temporary") {
      await db.journeyDelivery.update({
        where: { id: delivery.id },
        data: { lastEventAt: occurredAt },
      });
      return { delivery, handled: true };
    }
    const reason =
      typeof data?.reason === "string" ? data.reason.toLowerCase() : "";
    const deliveryStatus =
      data?.["delivery-status"] && typeof data["delivery-status"] === "object"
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
    await db.journeyDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "bounced",
        ...(delivery.bouncedAt ? {} : { bouncedAt: occurredAt }),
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
    await exitEnrollmentFromWebhook(
      delivery.enrollmentId,
      delivery.journeyId,
      delivery.versionId,
      delivery.stepId,
      "Bounced",
      occurredAt,
    );
    return { delivery, handled: true };
  }

  if (type === "opened") {
    const created = await db.journeyTrackingEvent.createMany({
      data: [
        {
          deliveryId: delivery.id,
          kind: "open",
          source: "mailgun_webhook",
          classification: "unverified_provider",
          reason: "resend_open_no_ua",
          dedupeKey: `mailgun:jopen:${eventId}`,
          occurredAt,
        },
      ],
      skipDuplicates: true,
    });
    if (created.count) {
      await recomputeJourneyDeliveryEngagement(delivery.id);
    }
    return { delivery, handled: true };
  }

  return { delivery, handled: false };
}

async function exitEnrollmentFromWebhook(
  enrollmentId: string,
  journeyId: string,
  versionId: string,
  stepId: string,
  reason: string,
  occurredAt: Date,
) {
  try {
    const updated = await db.journeyEnrollment.updateMany({
      where: { id: enrollmentId, status: "active" },
      data: {
        status: "exited",
        exitReason: reason,
        completedAt: occurredAt,
        leaseUntil: null,
      },
    });
    if (updated.count) {
      await db.journeyStepLog.create({
        data: {
          journeyId,
          versionId,
          enrollmentId,
          stepId,
          stepType: "send_email",
          outcome: "exited",
          detail: reason,
        },
      });
    }
  } catch {
    // Best-effort exit; consent check before next send still guarantees no delivery.
  }
}
