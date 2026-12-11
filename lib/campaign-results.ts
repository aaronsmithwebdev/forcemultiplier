import { Prisma } from "@prisma/client";
import { db } from "./db";
import { AppError } from "./errors";
import { APPLE_FEED_ID } from "./campaign-tracking";

export type CampaignListMetrics = {
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
  unsubscribed: number;
  opened: number;
  inferredOpened: number;
  proxyOnlyOpened: number;
  clicked: number;
  botOnlyClicked: number;
  openRate: number;
  clickRate: number;
  rateBasis: "delivered" | "sent";
};

export type RecipientFilter =
  | "all"
  | "opened"
  | "clicked"
  | "apple_mpp"
  | "not_opened"
  | "bounced"
  | "complained"
  | "unsubscribed"
  | "bot_clicked";

function rate(numerator: number, denominator: number) {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 1000) / 10;
}

export async function campaignListMetrics(
  sendIds: string[],
): Promise<Map<string, CampaignListMetrics>> {
  const result = new Map<string, CampaignListMetrics>();
  const uniqueIds = [...new Set(sendIds)].filter(Boolean);
  if (!uniqueIds.length) return result;

  type MetricRow = {
    sendId: string;
    sent: bigint;
    delivered: bigint;
    bounced: bigint;
    complained: bigint;
    unsubscribed: bigint;
    opened: bigint;
    inferredOpened: bigint;
    proxyOnlyOpened: bigint;
    clicked: bigint;
    botOnlyClicked: bigint;
  };

  const rows = await db.$queryRaw<MetricRow[]>(Prisma.sql`
    SELECT
      "sendId",
      COUNT(*) AS sent,
      COUNT(*) FILTER (WHERE "deliveredAt" IS NOT NULL) AS delivered,
      COUNT(*) FILTER (WHERE "bouncedAt" IS NOT NULL) AS bounced,
      COUNT(*) FILTER (WHERE "complainedAt" IS NOT NULL) AS complained,
      COUNT(*) FILTER (WHERE "unsubscribedAt" IS NOT NULL) AS unsubscribed,
      COUNT(*) FILTER (WHERE "openedAt" IS NOT NULL) AS opened,
      COUNT(*) FILTER (WHERE "openSource" = 'inferred_click') AS "inferredOpened",
      COUNT(*) FILTER (WHERE "openedAt" IS NULL AND "proxyOpenedAt" IS NOT NULL) AS "proxyOnlyOpened",
      COUNT(*) FILTER (WHERE "clickedAt" IS NOT NULL) AS clicked,
      COUNT(*) FILTER (WHERE "clickedAt" IS NULL AND "botClickedAt" IS NOT NULL) AS "botOnlyClicked"
    FROM "forcemultiplier"."CampaignRecipient"
    WHERE "sendId" IN (${Prisma.join(uniqueIds)})
      AND status <> 'suppressed'
    GROUP BY "sendId"
  `);

  for (const row of rows) {
    const sent = Number(row.sent);
    const delivered = Number(row.delivered);
    const opened = Number(row.opened);
    const clicked = Number(row.clicked);
    const rateBasis: "delivered" | "sent" =
      delivered > 0 ? "delivered" : "sent";
    const denom = rateBasis === "delivered" ? delivered : sent;
    result.set(row.sendId, {
      sent,
      delivered,
      bounced: Number(row.bounced),
      complained: Number(row.complained),
      unsubscribed: Number(row.unsubscribed),
      opened,
      inferredOpened: Number(row.inferredOpened),
      proxyOnlyOpened: Number(row.proxyOnlyOpened),
      clicked,
      botOnlyClicked: Number(row.botOnlyClicked),
      openRate: rate(opened, denom),
      clickRate: rate(clicked, denom),
      rateBasis,
    });
  }

  return result;
}

export async function getCampaignResults(campaignId: string) {
  const [campaign, ipFeed] = await Promise.all([
    db.campaign.findUnique({
      where: { id: campaignId },
      select: {
        id: true,
        name: true,
        subject: true,
        preheader: true,
        fromName: true,
        fromEmail: true,
        serviceNotice: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        send: {
          select: {
            id: true,
            status: true,
            subject: true,
            fromName: true,
            fromEmail: true,
            serviceNotice: true,
            broadcastId: true,
            scheduledAt: true,
            createdAt: true,
            finishedAt: true,
            counts: true,
            error: true,
          },
        },
      },
    }),
    db.trackingIpFeed.findUnique({
      where: { id: APPLE_FEED_ID },
      select: { cidrs: true, fetchedAt: true },
    }),
  ]);

  if (!campaign) throw new AppError("Campaign not found.", 404);
  if (!campaign.send) {
    return {
      campaign: {
        id: campaign.id,
        name: campaign.name,
        subject: campaign.subject,
        fromName: campaign.fromName,
        fromEmail: campaign.fromEmail,
        serviceNotice: campaign.serviceNotice,
        status: campaign.status,
      },
      send: null,
      summary: null,
      filtering: [],
      links: [],
      timeline: [],
      trackingHealth: {
        hasDeliveryWebhooks: false,
        appleIpFeedFetchedAt: ipFeed?.fetchedAt ?? null,
        appleIpFeedCount: ipFeed?.cidrs
          ? ipFeed.cidrs.split(/\r?\n/).filter(Boolean).length
          : 0,
      },
    };
  }

  const sendId = campaign.send.id;

  type SummaryRow = {
    sent: bigint;
    delivered: bigint;
    bounced: bigint;
    complained: bigint;
    unsubscribed: bigint;
    opened: bigint;
    pixelOpened: bigint;
    inferredOpened: bigint;
    proxyOnlyOpened: bigint;
    proxyAnyOpened: bigint;
    clicked: bigint;
    botOnlyClicked: bigint;
    botAnyClicked: bigint;
    totalHumanOpens: bigint;
    totalProxyOpens: bigint;
    totalHumanClicks: bigint;
    totalBotClicks: bigint;
  };

  type LinkStatsRow = {
    linkId: string;
    uniqueHumanClicks: bigint;
    totalHumanClicks: bigint;
    uniqueBotClicks: bigint;
    totalBotClicks: bigint;
  };

  type FilterBreakdownRow = {
    kind: string;
    classification: string;
    reason: string | null;
    events: bigint;
    recipients: bigint;
  };

  type TimelineRow = {
    bucket: Date;
    humanOpens: bigint;
    proxyOpens: bigint;
    humanClicks: bigint;
    botClicks: bigint;
  };

  const [summaryRows, links, linkStats, filterRows, timeBounds] =
    await Promise.all([
      db.$queryRaw<SummaryRow[]>(Prisma.sql`
        SELECT
          COUNT(*) AS sent,
          COUNT(*) FILTER (WHERE "deliveredAt" IS NOT NULL) AS delivered,
          COUNT(*) FILTER (WHERE "bouncedAt" IS NOT NULL) AS bounced,
          COUNT(*) FILTER (WHERE "complainedAt" IS NOT NULL) AS complained,
          COUNT(*) FILTER (WHERE "unsubscribedAt" IS NOT NULL) AS unsubscribed,
          COUNT(*) FILTER (WHERE "openedAt" IS NOT NULL) AS opened,
          COUNT(*) FILTER (WHERE "openSource" = 'pixel') AS "pixelOpened",
          COUNT(*) FILTER (WHERE "openSource" = 'inferred_click') AS "inferredOpened",
          COUNT(*) FILTER (WHERE "openedAt" IS NULL AND "proxyOpenedAt" IS NOT NULL) AS "proxyOnlyOpened",
          COUNT(*) FILTER (WHERE "proxyOpenedAt" IS NOT NULL) AS "proxyAnyOpened",
          COUNT(*) FILTER (WHERE "clickedAt" IS NOT NULL) AS clicked,
          COUNT(*) FILTER (WHERE "clickedAt" IS NULL AND "botClickedAt" IS NOT NULL) AS "botOnlyClicked",
          COUNT(*) FILTER (WHERE "botClickedAt" IS NOT NULL) AS "botAnyClicked",
          COALESCE(SUM("openCount"), 0) AS "totalHumanOpens",
          COALESCE(SUM("proxyOpenCount"), 0) AS "totalProxyOpens",
          COALESCE(SUM("clickCount"), 0) AS "totalHumanClicks",
          COALESCE(SUM("botClickCount"), 0) AS "totalBotClicks"
        FROM "forcemultiplier"."CampaignRecipient"
        WHERE "sendId" = ${sendId}
          AND status <> 'suppressed'
      `),
      db.campaignLink.findMany({
        where: { sendId },
        orderBy: { position: "asc" },
        select: {
          id: true,
          position: true,
          url: true,
          label: true,
          dynamicField: true,
        },
      }),
      db.$queryRaw<LinkStatsRow[]>(Prisma.sql`
        SELECT
          "linkId",
          COUNT(DISTINCT email) FILTER (WHERE classification = 'human') AS "uniqueHumanClicks",
          COUNT(*) FILTER (WHERE classification = 'human') AS "totalHumanClicks",
          COUNT(DISTINCT email) FILTER (WHERE classification != 'human') AS "uniqueBotClicks",
          COUNT(*) FILTER (WHERE classification != 'human') AS "totalBotClicks"
        FROM "forcemultiplier"."CampaignTrackingEvent"
        WHERE "sendId" = ${sendId}
          AND kind = 'click'
          AND "linkId" IS NOT NULL
        GROUP BY "linkId"
      `),
      db.$queryRaw<FilterBreakdownRow[]>(Prisma.sql`
        SELECT
          kind,
          classification,
          reason,
          COUNT(*) AS events,
          COUNT(DISTINCT email) AS recipients
        FROM "forcemultiplier"."CampaignTrackingEvent"
        WHERE "sendId" = ${sendId}
          AND classification != 'human'
        GROUP BY kind, classification, reason
        ORDER BY COUNT(*) DESC
      `),
      db.campaignTrackingEvent.aggregate({
        where: { sendId },
        _min: { occurredAt: true },
        _max: { occurredAt: true },
      }),
    ]);

  const spanMs =
    timeBounds._min.occurredAt && timeBounds._max.occurredAt
      ? timeBounds._max.occurredAt.getTime() -
        timeBounds._min.occurredAt.getTime()
      : 0;
  const granularity = spanMs > 72 * 3_600_000 ? "day" : "hour";
  const bucketSql =
    granularity === "day"
      ? Prisma.sql`date_trunc('day', "occurredAt")`
      : Prisma.sql`date_trunc('hour', "occurredAt")`;

  const timelineRows = timeBounds._min.occurredAt
    ? await db.$queryRaw<TimelineRow[]>(Prisma.sql`
        SELECT
          ${bucketSql} AS bucket,
          COUNT(*) FILTER (WHERE kind = 'open' AND classification = 'human') AS "humanOpens",
          COUNT(*) FILTER (WHERE kind = 'open' AND classification != 'human') AS "proxyOpens",
          COUNT(*) FILTER (WHERE kind = 'click' AND classification = 'human') AS "humanClicks",
          COUNT(*) FILTER (WHERE kind = 'click' AND classification != 'human') AS "botClicks"
        FROM "forcemultiplier"."CampaignTrackingEvent"
        WHERE "sendId" = ${sendId}
        GROUP BY 1
        ORDER BY 1 ASC
        LIMIT 72
      `)
    : [];

  const row = summaryRows[0];
  const sent = Number(row?.sent ?? 0);
  const delivered = Number(row?.delivered ?? 0);
  const bounced = Number(row?.bounced ?? 0);
  const complained = Number(row?.complained ?? 0);
  const unsubscribed = Number(row?.unsubscribed ?? 0);
  const opened = Number(row?.opened ?? 0);
  const pixelOpened = Number(row?.pixelOpened ?? 0);
  const inferredOpened = Number(row?.inferredOpened ?? 0);
  const proxyOnlyOpened = Number(row?.proxyOnlyOpened ?? 0);
  const proxyAnyOpened = Number(row?.proxyAnyOpened ?? 0);
  const clicked = Number(row?.clicked ?? 0);
  const botOnlyClicked = Number(row?.botOnlyClicked ?? 0);
  const botAnyClicked = Number(row?.botAnyClicked ?? 0);
  const totalHumanOpens = Number(row?.totalHumanOpens ?? 0);
  const totalProxyOpens = Number(row?.totalProxyOpens ?? 0);
  const totalHumanClicks = Number(row?.totalHumanClicks ?? 0);
  const totalBotClicks = Number(row?.totalBotClicks ?? 0);

  const rateBasis: "delivered" | "sent" = delivered > 0 ? "delivered" : "sent";
  const denom = rateBasis === "delivered" ? delivered : sent;
  const rawOpened = opened + proxyOnlyOpened;
  const rawClicked = clicked + botOnlyClicked;

  const statsByLink = new Map(linkStats.map((item) => [item.linkId, item]));
  const linkResults = links
    .map((link) => {
      const stat = statsByLink.get(link.id);
      const uniqueHumanClicks = Number(stat?.uniqueHumanClicks ?? 0);
      const totalHumanLinkClicks = Number(stat?.totalHumanClicks ?? 0);
      const uniqueBotClicks = Number(stat?.uniqueBotClicks ?? 0);
      const totalBotLinkClicks = Number(stat?.totalBotClicks ?? 0);
      return {
        ...link,
        uniqueHumanClicks,
        totalHumanClicks: totalHumanLinkClicks,
        uniqueBotClicks,
        totalBotClicks: totalBotLinkClicks,
        clickRate: rate(uniqueHumanClicks, denom),
        shareOfClickers: rate(uniqueHumanClicks, clicked),
      };
    })
    .sort(
      (a, b) =>
        b.uniqueHumanClicks - a.uniqueHumanClicks ||
        b.totalHumanClicks - a.totalHumanClicks ||
        a.position - b.position,
    );

  return {
    campaign: {
      id: campaign.id,
      name: campaign.name,
      subject: campaign.send.subject || campaign.subject,
      fromName: campaign.send.fromName || campaign.fromName,
      fromEmail: campaign.send.fromEmail || campaign.fromEmail,
      serviceNotice: campaign.send.serviceNotice,
      status: campaign.status,
    },
    send: {
      id: campaign.send.id,
      status: campaign.send.status,
      broadcastId: campaign.send.broadcastId,
      scheduledAt: campaign.send.scheduledAt,
      createdAt: campaign.send.createdAt,
      finishedAt: campaign.send.finishedAt,
      error: campaign.send.error,
    },
    summary: {
      sent,
      delivered,
      deliveryRate: sent > 0 && delivered > 0 ? rate(delivered, sent) : null,
      bounced,
      bounceRate: rate(bounced, sent),
      complained,
      complaintRate: rate(complained, denom),
      unsubscribed,
      unsubscribeRate: rate(unsubscribed, denom),
      rateBasis,
      opened,
      openRate: rate(opened, denom),
      pixelOpened,
      inferredOpened,
      totalHumanOpens,
      proxyOnlyOpened,
      proxyAnyOpened,
      totalProxyOpens,
      rawOpened,
      rawOpenRate: rate(rawOpened, denom),
      clicked,
      clickRate: rate(clicked, denom),
      clickToOpenRate: rate(clicked, opened),
      totalHumanClicks,
      botOnlyClicked,
      botAnyClicked,
      totalBotClicks,
      rawClicked,
      rawClickRate: rate(rawClicked, denom),
    },
    filtering: filterRows.map((item) => ({
      kind: item.kind,
      classification: item.classification,
      reason: item.reason,
      events: Number(item.events),
      recipients: Number(item.recipients),
    })),
    links: linkResults,
    timeline: {
      granularity,
      points: timelineRows.map((item) => ({
        bucket: item.bucket.toISOString(),
        humanOpens: Number(item.humanOpens),
        proxyOpens: Number(item.proxyOpens),
        humanClicks: Number(item.humanClicks),
        botClicks: Number(item.botClicks),
      })),
    },
    trackingHealth: {
      hasDeliveryWebhooks: delivered > 0 || bounced > 0 || complained > 0,
      appleIpFeedFetchedAt: ipFeed?.fetchedAt ?? null,
      appleIpFeedCount: ipFeed?.cidrs
        ? ipFeed.cidrs.split(/\r?\n/).filter(Boolean).length
        : 0,
    },
  };
}

function recipientWhere(
  sendId: string,
  filter: RecipientFilter,
  search: string,
  linkEmails?: string[] | null,
): Prisma.CampaignRecipientWhereInput {
  const where: Prisma.CampaignRecipientWhereInput = {
    sendId,
    status: { not: "suppressed" },
  };
  if (linkEmails !== undefined && linkEmails !== null) {
    where.email = { in: linkEmails };
  }
  const q = search.trim().slice(0, 100);
  if (q) {
    where.OR = [
      { email: { contains: q, mode: "insensitive" } },
      { name: { contains: q, mode: "insensitive" } },
    ];
  }
  if (filter === "opened") where.openedAt = { not: null };
  else if (filter === "clicked") where.clickedAt = { not: null };
  else if (filter === "apple_mpp") {
    where.openedAt = null;
    where.proxyOpenedAt = { not: null };
  } else if (filter === "not_opened") {
    where.openedAt = null;
    where.proxyOpenedAt = null;
    where.bouncedAt = null;
  } else if (filter === "bounced") where.bouncedAt = { not: null };
  else if (filter === "complained") where.complainedAt = { not: null };
  else if (filter === "unsubscribed") where.unsubscribedAt = { not: null };
  else if (filter === "bot_clicked") where.botClickedAt = { not: null };
  return where;
}

async function emailsForLink(
  sendId: string,
  linkId: string,
  includeBots = false,
): Promise<string[]> {
  const rows = await db.campaignTrackingEvent.findMany({
    where: {
      sendId,
      linkId,
      kind: "click",
      ...(includeBots ? {} : { classification: "human" }),
    },
    distinct: ["email"],
    select: { email: true },
  });
  return rows.map((row) => row.email);
}

export async function getCampaignResultRecipients(
  campaignId: string,
  options: {
    filter?: RecipientFilter;
    linkId?: string;
    includeBots?: boolean;
    search?: string;
    page?: number;
    pageSize?: number;
  } = {},
) {
  const send = await db.campaignSend.findUnique({
    where: { campaignId },
    select: { id: true },
  });
  if (!send) throw new AppError("Campaign send not found.", 404);

  const filter = options.filter ?? "all";
  const pageSize = Math.min(Math.max(options.pageSize ?? 50, 1), 100);
  const page = Math.max(options.page ?? 1, 1);

  const linkEmails = options.linkId
    ? await emailsForLink(send.id, options.linkId, options.includeBots)
    : null;
  const where = recipientWhere(
    send.id,
    filter,
    options.search ?? "",
    linkEmails,
  );

  const [total, recipients] = await Promise.all([
    db.campaignRecipient.count({ where }),
    db.campaignRecipient.findMany({
      where,
      orderBy: [
        { clickedAt: { sort: "desc", nulls: "last" } },
        { openedAt: { sort: "desc", nulls: "last" } },
        { proxyOpenedAt: { sort: "desc", nulls: "last" } },
        { email: "asc" },
      ],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        email: true,
        name: true,
        personId: true,
        status: true,
        deliveredAt: true,
        bouncedAt: true,
        bounceType: true,
        bounceDetail: true,
        complainedAt: true,
        unsubscribedAt: true,
        openedAt: true,
        openSource: true,
        openCount: true,
        proxyOpenedAt: true,
        proxyOpenCount: true,
        clickedAt: true,
        clickCount: true,
        botClickedAt: true,
        botClickCount: true,
        lastEventAt: true,
      },
    }),
  ]);

  const emails = recipients.map((row) => row.email);
  const clickEvents = emails.length
    ? await db.campaignTrackingEvent.findMany({
        where: {
          sendId: send.id,
          email: { in: emails },
          kind: "click",
          linkId: { not: null },
          ...(options.includeBots ? {} : { classification: "human" }),
        },
        orderBy: { occurredAt: "asc" },
        select: {
          email: true,
          linkId: true,
          classification: true,
          occurredAt: true,
          link: { select: { label: true, url: true } },
        },
      })
    : [];

  const clicksByEmail = new Map<
    string,
    Map<
      string,
      {
        linkId: string;
        label: string;
        url: string;
        clicks: number;
        firstClickedAt: Date;
      }
    >
  >();
  for (const event of clickEvents) {
    if (!event.linkId || !event.link) continue;
    let map = clicksByEmail.get(event.email);
    if (!map) {
      map = new Map();
      clicksByEmail.set(event.email, map);
    }
    const existing = map.get(event.linkId);
    if (existing) {
      existing.clicks += 1;
    } else {
      map.set(event.linkId, {
        linkId: event.linkId,
        label: event.link.label,
        url: event.link.url,
        clicks: 1,
        firstClickedAt: event.occurredAt,
      });
    }
  }

  return {
    total,
    page,
    pageSize,
    pages: Math.max(1, Math.ceil(total / pageSize)),
    recipients: recipients.map((row) => ({
      ...row,
      clickedLinks: [...(clicksByEmail.get(row.email)?.values() ?? [])],
    })),
  };
}

function safeCsvCell(value: string | number | null | undefined) {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export async function exportCampaignResultsCsv(
  campaignId: string,
  options: {
    filter?: RecipientFilter;
    linkId?: string;
    includeBots?: boolean;
    search?: string;
  } = {},
) {
  const campaign = await db.campaign.findUnique({
    where: { id: campaignId },
    select: { name: true, send: { select: { id: true } } },
  });
  if (!campaign?.send) throw new AppError("Campaign send not found.", 404);

  const sendId = campaign.send.id;
  const linkEmails = options.linkId
    ? await emailsForLink(sendId, options.linkId, options.includeBots)
    : null;
  const where = recipientWhere(
    sendId,
    options.filter ?? "all",
    options.search ?? "",
    linkEmails,
  );

  // ponytail: Capped at 50k rows to stay inside serverless response limits; stream if audiences outgrow this.
  const recipients = await db.campaignRecipient.findMany({
    where,
    orderBy: [{ email: "asc" }],
    take: 50_000,
    select: {
      email: true,
      name: true,
      status: true,
      deliveredAt: true,
      openedAt: true,
      openSource: true,
      openCount: true,
      proxyOpenedAt: true,
      proxyOpenCount: true,
      clickedAt: true,
      clickCount: true,
      botClickCount: true,
      bouncedAt: true,
      bounceType: true,
      bounceDetail: true,
      complainedAt: true,
      unsubscribedAt: true,
    },
  });

  const header = [
    "Email",
    "Name",
    "Delivery Status",
    "Delivered At",
    "Confirmed Opened",
    "Open Source",
    "First Open At",
    "Human Opens",
    "Apple MPP / Proxy Opens",
    "Human Clicked",
    "First Click At",
    "Human Clicks",
    "Filtered Bot Clicks",
    "Bounced At",
    "Bounce Type",
    "Bounce Detail",
    "Complained At",
    "Unsubscribed At",
  ];

  const lines = [
    header.map(safeCsvCell).join(","),
    ...recipients.map((row) =>
      [
        row.email,
        row.name ?? "",
        row.status,
        row.deliveredAt?.toISOString() ?? "",
        row.openedAt ? "Yes" : "No",
        row.openSource === "inferred_click"
          ? "Confirmed via click"
          : row.openSource === "pixel"
            ? "Direct open"
            : row.proxyOpenedAt
              ? "Apple MPP / Proxy only"
              : "",
        row.openedAt?.toISOString() ?? "",
        row.openCount,
        row.proxyOpenCount,
        row.clickedAt ? "Yes" : "No",
        row.clickedAt?.toISOString() ?? "",
        row.clickCount,
        row.botClickCount,
        row.bouncedAt?.toISOString() ?? "",
        row.bounceType ?? "",
        row.bounceDetail ?? "",
        row.complainedAt?.toISOString() ?? "",
        row.unsubscribedAt?.toISOString() ?? "",
      ]
        .map(safeCsvCell)
        .join(","),
    ),
  ];

  const slug =
    campaign.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "campaign";

  return {
    filename: `${slug}-results.csv`,
    csv: lines.join("\n"),
  };
}
