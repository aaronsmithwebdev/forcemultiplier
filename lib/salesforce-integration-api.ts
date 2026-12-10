import { createHash, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { normalizedEmail } from "./email";
import { AppError } from "./errors";
import { preferenceCategories, setCategoryPreferences } from "./preferences";
import { appUrl } from "./security";

export const SALESFORCE_CONTACT_ID_RE =
  /^003[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/;
const SALESFORCE_ORG_ID_RE = /^00D[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/;
const SENT_SEND_STATUSES = ["sent", "sending", "submitted"];
const SENT_RECIPIENT_STATUSES = ["submitted", "sent"];

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest();
}

export function verifyBearerToken(
  authorizationHeader: string | null,
  expectedSecret = process.env.SALESFORCE_INTEGRATION_API_KEY,
) {
  const configured = expectedSecret?.trim() || "";
  if (configured.length < 16)
    throw new AppError(
      "Salesforce integration API is not configured. Set SALESFORCE_INTEGRATION_API_KEY.",
      503,
    );
  const header = authorizationHeader?.trim() || "";
  if (!header.toLowerCase().startsWith("bearer "))
    throw new AppError("Missing or invalid Bearer token.", 401);
  const provided = header.slice(7).trim();
  if (!provided || !timingSafeEqual(sha256(provided), sha256(configured)))
    throw new AppError("Invalid Salesforce integration API token.", 401);
}

export async function requireSalesforceIntegrationAuth(request: Request) {
  verifyBearerToken(request.headers.get("authorization"));
  const requestedOrg = request.headers.get("x-salesforce-org-id")?.trim() || "";
  if (requestedOrg) {
    if (!SALESFORCE_ORG_ID_RE.test(requestedOrg))
      throw new AppError("Invalid X-Salesforce-Org-Id header.", 400);
    const connection = await db.connection.findUnique({
      where: { provider: "salesforce" },
      select: { externalId: true },
    });
    if (
      connection?.externalId &&
      connection.externalId !== requestedOrg &&
      connection.externalId.slice(0, 15) !== requestedOrg.slice(0, 15)
    )
      throw new AppError(
        "Salesforce org ID does not match the org connected to MitoNews.",
        403,
      );
  }
}

export type RecipientOutcome =
  | "unsubscribed"
  | "complained"
  | "bounced"
  | "clicked"
  | "opened"
  | "proxy_opened"
  | "delivered"
  | "sent";

export function classifyRecipientOutcome(recipient: {
  deliveredAt: Date | null;
  bouncedAt: Date | null;
  complainedAt: Date | null;
  unsubscribedAt: Date | null;
  openedAt: Date | null;
  proxyOpenedAt: Date | null;
  clickedAt: Date | null;
}): { outcome: RecipientOutcome; outcomeLabel: string } {
  if (recipient.unsubscribedAt)
    return { outcome: "unsubscribed", outcomeLabel: "Unsubscribed" };
  if (recipient.complainedAt)
    return { outcome: "complained", outcomeLabel: "Spam complaint" };
  if (recipient.bouncedAt)
    return { outcome: "bounced", outcomeLabel: "Bounced" };
  if (recipient.clickedAt)
    return { outcome: "clicked", outcomeLabel: "Clicked" };
  if (recipient.openedAt) return { outcome: "opened", outcomeLabel: "Opened" };
  if (recipient.proxyOpenedAt)
    return { outcome: "proxy_opened", outcomeLabel: "Opened (Apple MPP)" };
  if (recipient.deliveredAt)
    return { outcome: "delivered", outcomeLabel: "Delivered" };
  return { outcome: "sent", outcomeLabel: "Sent" };
}

type ResolvedContact = {
  found: boolean;
  orgId: string | null;
  personId: string | null;
  personIds: string[];
  salesforceId: string;
  email: string | null;
  historicalEmails: string[];
  firstName: string | null;
  lastName: string | null;
  name: string | null;
  salesforceOptedOut: boolean;
  mitoNewsUrl: string | null;
};

async function resolveSalesforceContact(
  contactId: string,
  fallbackEmail?: string | null,
): Promise<ResolvedContact> {
  if (!SALESFORCE_CONTACT_ID_RE.test(contactId))
    throw new AppError("Invalid Salesforce Contact ID.", 400);

  const normalizedFallback = normalizedEmail(fallbackEmail ?? null);
  const account = await db.connection.findUnique({
    where: { provider: "salesforce" },
    select: { externalId: true },
  });
  const orgId = account?.externalId ?? null;
  const salesforceIdFilter =
    contactId.length === 15 ? { startsWith: contactId } : { equals: contactId };

  let person = orgId
    ? await db.person.findFirst({
        where: { orgId, salesforceId: salesforceIdFilter },
      })
    : null;
  if (person?.mergedIntoId)
    person = await db.person.findUnique({
      where: { id: person.mergedIntoId },
    });

  const mirror = orgId
    ? await db.contactMirror.findFirst({
        where: { orgId, salesforceId: salesforceIdFilter, deletedAt: null },
      })
    : null;

  const aliases = person
    ? await db.person.findMany({
        where: { orgId: person.orgId, mergedIntoId: person.id },
        select: { id: true },
      })
    : [];
  const personIds = person ? [person.id, ...aliases.map((row) => row.id)] : [];

  const personEmails = personIds.length
    ? await db.personEmail.findMany({
        where: { personId: { in: personIds } },
        select: { email: true },
      })
    : [];

  const salesforceId =
    person?.salesforceId || mirror?.salesforceId || contactId;
  const primaryEmail =
    person?.email || mirror?.normalizedEmail || normalizedFallback || null;
  const historicalEmails = [
    ...new Set(
      [
        primaryEmail,
        person?.email,
        mirror?.normalizedEmail,
        normalizedFallback,
        ...personEmails.map((row) => row.email),
      ].filter((value): value is string => Boolean(value)),
    ),
  ];

  const firstName = person?.firstName ?? mirror?.firstName ?? null;
  const lastName = person?.lastName ?? mirror?.lastName ?? null;
  const name = [firstName, lastName].filter(Boolean).join(" ") || null;
  const base = appUrl();

  return {
    found: Boolean(person || mirror),
    orgId,
    personId: person?.id ?? null,
    personIds,
    salesforceId,
    email: primaryEmail,
    historicalEmails,
    firstName,
    lastName,
    name,
    salesforceOptedOut: Boolean(person?.optedOut || mirror?.optedOut),
    mitoNewsUrl: person
      ? `${base}/contacts/${encodeURIComponent(salesforceId)}`
      : null,
  };
}

function serializeContact(contact: ResolvedContact) {
  return {
    found: contact.found,
    personId: contact.personId,
    salesforceId: contact.salesforceId,
    email: contact.email,
    name: contact.name,
    firstName: contact.firstName,
    lastName: contact.lastName,
    historicalEmails: contact.historicalEmails,
    salesforceOptedOut: contact.salesforceOptedOut,
    mitoNewsUrl: contact.mitoNewsUrl,
  };
}

async function loadContactPreferences(contact: ResolvedContact) {
  const categories = await preferenceCategories();
  const base = appUrl();
  const email = contact.email;
  const categoryTitleById = new Map(categories.map((c) => [c.id, c.title]));

  if (!email) {
    return {
      consent: {
        globallyUnsubscribed: contact.salesforceOptedOut,
        suppression: null,
        lastResubscribedAt: null,
        managePreferencesUrl: `${base}/preferences`,
      },
      preferences: {
        email: null,
        categories: categories.map((category) => ({
          id: category.id,
          title: category.title,
          description: category.description,
          optedIn: false,
          recorded: false,
          source: null as string | null,
          updatedAt: null as string | null,
        })),
        recentChanges: [] as {
          id: string;
          categoryId: string | null;
          categoryTitle: string | null;
          optedIn: boolean | null;
          source: string;
          actor: string | null;
          createdAt: string;
        }[],
      },
    };
  }

  const [choices, suppression, optedOutPerson, globalChoice, recentEvents] =
    await Promise.all([
      db.categoryPreference.findMany({ where: { email } }),
      db.suppression.findUnique({ where: { email } }),
      db.person.findFirst({
        where: { email, mergedIntoId: null, optedOut: true },
        select: { id: true },
      }),
      db.preferenceEvent.findFirst({
        where: { email, source: "subscriber_unsubscribe_all" },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
      db.preferenceEvent.findMany({
        where: { email },
        orderBy: { createdAt: "desc" },
        take: 25,
      }),
    ]);

  const latestResubscription = await db.marketingResubscription.findFirst({
    where: { email, status: "completed" },
    orderBy: { consentAt: "desc" },
    select: { consentAt: true },
  });

  const resubscribedAfterGlobalChoice = Boolean(
    globalChoice &&
    latestResubscription &&
    latestResubscription.consentAt > globalChoice.createdAt,
  );
  const globallyUnsubscribed = Boolean(
    contact.salesforceOptedOut ||
    optedOutPerson ||
    (globalChoice && !resubscribedAfterGlobalChoice) ||
    (suppression &&
      ["global_unsubscribe", "marketing_unsubscribe"].includes(
        suppression.kind,
      )),
  );

  const byCategory = new Map(choices.map((row) => [row.categoryId, row]));

  return {
    consent: {
      globallyUnsubscribed,
      suppression: suppression
        ? {
            kind: suppression.kind,
            source: suppression.source,
            sourceRef: suppression.sourceRef,
            occurredAt: (
              suppression.occurredAt ?? suppression.createdAt
            ).toISOString(),
            createdAt: suppression.createdAt.toISOString(),
          }
        : null,
      lastResubscribedAt: latestResubscription?.consentAt.toISOString() ?? null,
      managePreferencesUrl: `${base}/preferences`,
    },
    preferences: {
      email,
      categories: categories.map((category) => {
        const choice = byCategory.get(category.id);
        return {
          id: category.id,
          title: category.title,
          description: category.description,
          optedIn: choice?.optedIn ?? false,
          recorded: Boolean(choice),
          source: choice?.source ?? null,
          updatedAt: choice ? choice.updatedAt.toISOString() : null,
        };
      }),
      recentChanges: recentEvents.map((event) => ({
        id: event.id,
        categoryId: event.categoryId,
        categoryTitle: event.categoryId
          ? (categoryTitleById.get(event.categoryId) ?? null)
          : null,
        optedIn: event.optedIn,
        source: event.source,
        actor: event.actorId,
        createdAt: event.createdAt.toISOString(),
      })),
    },
  };
}

async function loadContactCampaigns(
  contact: ResolvedContact,
  options: { limit: number; offset: number; includeBots: boolean },
) {
  const orMatchers: Prisma.CampaignRecipientWhereInput[] = [];
  if (contact.personIds.length)
    orMatchers.push({ personId: { in: contact.personIds } });
  if (contact.salesforceId.length === 18)
    orMatchers.push({ salesforceId: contact.salesforceId });
  else orMatchers.push({ salesforceId: { startsWith: contact.salesforceId } });
  if (contact.historicalEmails.length)
    orMatchers.push({ email: { in: contact.historicalEmails } });

  if (!orMatchers.length) {
    return {
      total: 0,
      limit: options.limit,
      offset: options.offset,
      hasMore: false,
      summary: {
        sent: 0,
        delivered: 0,
        opened: 0,
        proxyOnlyOpened: 0,
        clicked: 0,
        botOnlyClicked: 0,
        bounced: 0,
        complained: 0,
        unsubscribed: 0,
      },
      items: [],
    };
  }

  const where: Prisma.CampaignRecipientWhereInput = {
    OR: orMatchers,
    status: { in: SENT_RECIPIENT_STATUSES },
    send: { status: { in: SENT_SEND_STATUSES } },
  };

  const [allForSummary, pageRows, categories] = await Promise.all([
    db.campaignRecipient.findMany({
      where,
      select: {
        deliveredAt: true,
        bouncedAt: true,
        complainedAt: true,
        unsubscribedAt: true,
        openedAt: true,
        proxyOpenedAt: true,
        clickedAt: true,
        botClickedAt: true,
      },
    }),
    db.campaignRecipient.findMany({
      where,
      orderBy: [
        { send: { finishedAt: "desc" } },
        { send: { createdAt: "desc" } },
      ],
      skip: options.offset,
      take: options.limit,
      include: {
        send: {
          select: {
            id: true,
            status: true,
            subject: true,
            fromName: true,
            fromEmail: true,
            serviceNotice: true,
            preferenceCategoryId: true,
            createdAt: true,
            finishedAt: true,
            campaign: { select: { id: true, name: true } },
          },
        },
      },
    }),
    preferenceCategories(),
  ]);

  const summary = {
    sent: allForSummary.length,
    delivered: 0,
    opened: 0,
    proxyOnlyOpened: 0,
    clicked: 0,
    botOnlyClicked: 0,
    bounced: 0,
    complained: 0,
    unsubscribed: 0,
  };
  for (const row of allForSummary) {
    if (row.deliveredAt) summary.delivered++;
    if (row.openedAt) summary.opened++;
    else if (row.proxyOpenedAt) summary.proxyOnlyOpened++;
    if (row.clickedAt) summary.clicked++;
    else if (row.botClickedAt) summary.botOnlyClicked++;
    if (row.bouncedAt) summary.bounced++;
    if (row.complainedAt) summary.complained++;
    if (row.unsubscribedAt) summary.unsubscribed++;
  }

  const sendIds = [...new Set(pageRows.map((row) => row.sendId))];
  const pageEmails = [...new Set(pageRows.map((row) => row.email))];
  const clickEvents =
    sendIds.length && pageEmails.length
      ? await db.campaignTrackingEvent.findMany({
          where: {
            sendId: { in: sendIds },
            email: { in: pageEmails },
            kind: "click",
            ...(options.includeBots ? {} : { classification: "human" }),
            linkId: { not: null },
          },
          orderBy: { occurredAt: "desc" },
          include: {
            link: { select: { url: true, label: true } },
          },
        })
      : [];

  const clicksByRecipient = new Map<
    string,
    Map<
      string,
      { url: string; label: string; clickedAt: string; clicks: number }
    >
  >();
  for (const event of clickEvents) {
    if (!event.link) continue;
    const key = `${event.sendId}\0${event.email}`;
    const byUrl = clicksByRecipient.get(key) ?? new Map();
    const existing = byUrl.get(event.link.url);
    if (existing) existing.clicks++;
    else
      byUrl.set(event.link.url, {
        url: event.link.url,
        label: event.link.label || event.link.url,
        clickedAt: event.occurredAt.toISOString(),
        clicks: 1,
      });
    clicksByRecipient.set(key, byUrl);
  }

  const categoryTitleById = new Map(categories.map((c) => [c.id, c.title]));
  const base = appUrl();

  const items = pageRows.map((row) => {
    const { outcome, outcomeLabel } = classifyRecipientOutcome(row);
    const key = `${row.sendId}\0${row.email}`;
    const clickedLinks = [...(clicksByRecipient.get(key)?.values() ?? [])];
    const sentAt = (row.send.finishedAt ?? row.send.createdAt).toISOString();
    return {
      sendId: row.sendId,
      campaignId: row.send.campaign.id,
      campaignName: row.send.campaign.name,
      subject: row.send.subject,
      fromName: row.send.fromName,
      fromEmail: row.send.fromEmail,
      serviceNotice: row.send.serviceNotice,
      preferenceCategoryId: row.send.preferenceCategoryId,
      preferenceCategoryTitle: row.send.preferenceCategoryId
        ? (categoryTitleById.get(row.send.preferenceCategoryId) ?? null)
        : null,
      email: row.email,
      sentAt,
      sendStatus: row.send.status,
      outcome,
      outcomeLabel,
      delivery: {
        status: row.status,
        delivered: Boolean(row.deliveredAt),
        deliveredAt: row.deliveredAt?.toISOString() ?? null,
        bounced: Boolean(row.bouncedAt),
        bouncedAt: row.bouncedAt?.toISOString() ?? null,
        bounceType: row.bounceType,
        bounceDetail: row.bounceDetail,
        complained: Boolean(row.complainedAt),
        complainedAt: row.complainedAt?.toISOString() ?? null,
        unsubscribed: Boolean(row.unsubscribedAt),
        unsubscribedAt: row.unsubscribedAt?.toISOString() ?? null,
      },
      engagement: {
        opened: Boolean(row.openedAt),
        openedAt: row.openedAt?.toISOString() ?? null,
        openSource: row.openSource,
        openCount: row.openCount,
        proxyOpened: Boolean(row.proxyOpenedAt),
        proxyOpenedAt: row.proxyOpenedAt?.toISOString() ?? null,
        proxyOpenCount: row.proxyOpenCount,
        clicked: Boolean(row.clickedAt),
        clickedAt: row.clickedAt?.toISOString() ?? null,
        clickCount: row.clickCount,
        botClicked: Boolean(row.botClickedAt),
        botClickedAt: row.botClickedAt?.toISOString() ?? null,
        botClickCount: row.botClickCount,
        lastEventAt: row.lastEventAt?.toISOString() ?? null,
        clickedLinks,
      },
      mitoNewsCampaignUrl: `${base}/campaigns/${encodeURIComponent(row.send.campaign.id)}/results`,
    };
  });

  return {
    total: summary.sent,
    limit: options.limit,
    offset: options.offset,
    hasMore: options.offset + items.length < summary.sent,
    summary,
    items,
  };
}

async function loadContactAudiences(contact: ResolvedContact) {
  if (!contact.personIds.length) return [];
  const snapshots = await db.audienceMember.findMany({
    where: {
      personId: { in: contact.personIds },
      run: { status: "completed" },
    },
    orderBy: { run: { createdAt: "desc" } },
    include: {
      run: {
        select: {
          id: true,
          audienceId: true,
          createdAt: true,
          finishedAt: true,
          audience: { select: { id: true, name: true } },
        },
      },
    },
  });
  const audienceIds = [...new Set(snapshots.map((row) => row.run.audienceId))];
  if (!audienceIds.length) return [];
  const latestRuns = await db.pullRun.findMany({
    where: { audienceId: { in: audienceIds }, status: "completed" },
    orderBy: [{ audienceId: "asc" }, { createdAt: "desc" }],
    distinct: ["audienceId"],
    select: { id: true, audienceId: true },
  });
  const latestByAudience = new Map(
    latestRuns.map((row) => [row.audienceId, row.id]),
  );
  return [
    ...new Map(
      [...snapshots]
        .reverse()
        .map((snapshot) => [snapshot.run.audienceId, snapshot]),
    ).values(),
  ]
    .map((snapshot) => ({
      id: snapshot.run.audience.id,
      name: snapshot.run.audience.name,
      current:
        latestByAudience.get(snapshot.run.audienceId) === snapshot.run.id,
      lastSeenAt: (
        snapshot.run.finishedAt ?? snapshot.run.createdAt
      ).toISOString(),
    }))
    .sort(
      (a, b) =>
        Number(b.current) - Number(a.current) || a.name.localeCompare(b.name),
    );
}

export async function getSalesforceContactOverview(
  contactId: string,
  options: {
    email?: string | null;
    limit?: number;
    offset?: number;
    includeBots?: boolean;
  } = {},
) {
  const limit = Math.max(1, Math.min(100, options.limit ?? 25));
  const offset = Math.max(0, options.offset ?? 0);
  const contact = await resolveSalesforceContact(contactId, options.email);
  const [prefData, campaigns, audiences] = await Promise.all([
    loadContactPreferences(contact),
    loadContactCampaigns(contact, {
      limit,
      offset,
      includeBots: Boolean(options.includeBots),
    }),
    loadContactAudiences(contact),
  ]);
  return {
    contact: serializeContact(contact),
    consent: prefData.consent,
    preferences: prefData.preferences,
    campaigns,
    audiences,
  };
}

export async function getSalesforceContactCampaigns(
  contactId: string,
  options: {
    email?: string | null;
    limit?: number;
    offset?: number;
    includeBots?: boolean;
  } = {},
) {
  const limit = Math.max(1, Math.min(100, options.limit ?? 25));
  const offset = Math.max(0, options.offset ?? 0);
  const contact = await resolveSalesforceContact(contactId, options.email);
  return {
    contact: serializeContact(contact),
    campaigns: await loadContactCampaigns(contact, {
      limit,
      offset,
      includeBots: Boolean(options.includeBots),
    }),
  };
}

export async function getSalesforceContactPreferences(
  contactId: string,
  options: { email?: string | null } = {},
) {
  const contact = await resolveSalesforceContact(contactId, options.email);
  const prefData = await loadContactPreferences(contact);
  return {
    contact: serializeContact(contact),
    consent: prefData.consent,
    preferences: prefData.preferences,
  };
}

export async function updateSalesforceContactPreferences(
  contactId: string,
  input: {
    email?: string | null;
    actor?: string | null;
    choices: { categoryId: string; optedIn: boolean }[];
  },
) {
  const contact = await resolveSalesforceContact(contactId, input.email);
  if (!contact.email)
    throw new AppError(
      "This Contact has no valid email address in MitoNews. Include their email address in the request.",
      400,
    );
  await setCategoryPreferences(
    contact.email,
    input.choices,
    "salesforce_staff",
    input.actor?.trim().slice(0, 120) || undefined,
  );
  const prefData = await loadContactPreferences(contact);
  return {
    contact: serializeContact(contact),
    consent: prefData.consent,
    preferences: prefData.preferences,
  };
}
