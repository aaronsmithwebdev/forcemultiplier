import { Prisma, type ContactMirrorSync } from "@prisma/client";
import { db } from "./db";
import { defaultTimeZone, formatDate } from "./time-zone";

export const MIRROR_CONTACTS_PAGE_SIZE = 50;
const MAX_CONTACTS_PAGE = 3_000;

export type MirrorContactStatus =
  "all" | "not_opted_out" | "opted_out" | "no_email";

export function parseMirrorContactStatus(value?: string): MirrorContactStatus {
  if (
    value === "not_opted_out" ||
    value === "opted_out" ||
    value === "no_email"
  )
    return value;
  return "all";
}

export function parseContactsPage(value?: string) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0
    ? Math.min(parsed, MAX_CONTACTS_PAGE)
    : 1;
}

export function mirrorContactName(contact: {
  firstName: string | null;
  lastName: string | null;
}) {
  return (
    [contact.firstName, contact.lastName].filter(Boolean).join(" ") ||
    "Unnamed contact"
  );
}

export function contactsPageHref({
  q = "",
  status = "all",
  page = 1,
}: {
  q?: string;
  status?: MirrorContactStatus;
  page?: number;
}) {
  const params = new URLSearchParams();
  const search = q.trim().slice(0, 100);
  if (search) params.set("q", search);
  if (status !== "all") params.set("status", status);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/contacts?${query}` : "/contacts";
}

// ponytail: Unindexed ILIKE filters and OFFSET pagination scan active org rows; add pg_trgm indexes and keyset pagination if mirror lookups become slow.
export function mirrorContactsWhere(
  orgId: string,
  search = "",
  status: MirrorContactStatus = "all",
): Prisma.ContactMirrorWhereInput {
  const terms = search
    .trim()
    .slice(0, 100)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5);
  return {
    orgId,
    deletedAt: null,
    ...(status === "not_opted_out"
      ? { optedOut: false }
      : status === "opted_out"
        ? { optedOut: true }
        : status === "no_email"
          ? { email: null }
          : {}),
    ...(terms.length
      ? {
          AND: terms.map((term) => ({
            OR: [
              { firstName: { contains: term, mode: "insensitive" } },
              { lastName: { contains: term, mode: "insensitive" } },
              { email: { contains: term, mode: "insensitive" } },
              { salesforceId: { contains: term, mode: "insensitive" } },
            ],
          })),
        }
      : {}),
  };
}

export function mirrorStatusSummary(
  sync: Pick<
    ContactMirrorSync,
    | "enabled"
    | "phase"
    | "processed"
    | "total"
    | "lastCompletedAt"
    | "error"
    | "orgId"
  > | null,
  timeZone = defaultTimeZone,
) {
  if (!sync || !sync.orgId)
    return "The Salesforce Contact mirror has not run yet.";
  const last = sync.lastCompletedAt
    ? ` Last completed ${formatDate(sync.lastCompletedAt, timeZone)}.`
    : "";
  if (sync.error) return `Last sync error: ${sync.error}${last}`;
  if (!sync.enabled) return `Mirror sync is paused.${last}`;
  if (
    sync.phase === "bootstrap" ||
    sync.phase === "incremental" ||
    sync.phase === "excluded"
  ) {
    const progress = sync.total
      ? `${sync.processed.toLocaleString()} of ${sync.total.toLocaleString()} Contacts processed.`
      : `${sync.processed.toLocaleString()} Contacts processed.`;
    return `Mirror sync is running (${progress})${last}`;
  }
  if (sync.phase === "backfill")
    return `Mirror is filling newly added fields (${sync.processed.toLocaleString()} Contacts checked).${last}`;
  return sync.lastCompletedAt
    ? `Mirror is up to date. Last completed ${formatDate(sync.lastCompletedAt, timeZone)}.`
    : "Mirror sync is enabled and waiting for its next run.";
}

export async function listMirrorContacts({
  q = "",
  status = "all",
  page = 1,
}: {
  q?: string;
  status?: MirrorContactStatus;
  page?: number;
}) {
  const search = q.trim().slice(0, 100);
  const currentPage = parseContactsPage(String(page));
  const [sync, salesforce, settings] = await Promise.all([
    db.contactMirrorSync.findUnique({ where: { id: "salesforce" } }),
    db.connection.findUnique({
      where: { provider: "salesforce" },
      select: { externalId: true, tokens: true, instanceUrl: true },
    }),
    db.workspaceSettings.findUnique({
      where: { id: "workspace" },
      select: { timeZone: true },
    }),
  ]);
  const timeZone = settings?.timeZone ?? defaultTimeZone;
  const salesforceConnected = Boolean(
    salesforce?.tokens && salesforce.externalId,
  );
  const orgMismatch = Boolean(
    salesforceConnected && sync?.orgId && sync.orgId !== salesforce?.externalId,
  );
  const currentOrg = Boolean(
    salesforceConnected && sync?.orgId && sync.orgId === salesforce?.externalId,
  );
  const extraFields = Array.isArray(sync?.fields)
    ? sync.fields.filter((field): field is string => typeof field === "string")
    : [];

  if (!currentOrg || !sync?.orgId) {
    return {
      contacts: [],
      totalCount: 0,
      filteredCount: 0,
      extraFields: [],
      page: currentPage,
      search,
      status,
      timeZone,
      salesforceConnected,
      orgMismatch,
      sync,
    };
  }

  const orgId = sync.orgId;
  const filtered = Boolean(search || status !== "all");
  const where = mirrorContactsWhere(orgId, search, status);
  const [totalCount, filteredCount, contacts] = await Promise.all([
    db.contactMirror.count({ where: { orgId, deletedAt: null } }),
    filtered
      ? db.contactMirror.count({ where })
      : Promise.resolve<number | null>(null),
    db.contactMirror.findMany({
      where,
      orderBy: [
        { lastName: "asc" },
        { firstName: "asc" },
        { email: "asc" },
        { salesforceId: "asc" },
      ],
      skip: (currentPage - 1) * MIRROR_CONTACTS_PAGE_SIZE,
      take: MIRROR_CONTACTS_PAGE_SIZE,
    }),
  ]);

  return {
    contacts,
    totalCount,
    filteredCount: filteredCount ?? totalCount,
    extraFields,
    page: currentPage,
    search,
    status,
    timeZone,
    salesforceConnected,
    orgMismatch,
    sync,
  };
}

type FieldSnapshot = {
  data: unknown;
  run: {
    fields: unknown;
    finishedAt: Date | null;
    createdAt: Date;
    audience: { id: string; name: string };
  };
};

function valueAt(record: unknown, path: string) {
  return path
    .split(".")
    .reduce<unknown>(
      (value, key) =>
        value && typeof value === "object"
          ? (value as Record<string, unknown>)[key]
          : undefined,
      record,
    );
}

export function contactFieldValues(snapshots: FieldSnapshot[]) {
  const values = new Map<
    string,
    {
      field: string;
      value: unknown;
      audience: FieldSnapshot["run"]["audience"];
      capturedAt: Date;
    }
  >();
  for (const snapshot of snapshots) {
    const fields = Array.isArray(snapshot.run.fields)
      ? snapshot.run.fields.filter(
          (field): field is string => typeof field === "string",
        )
      : [];
    for (const field of fields)
      if (!values.has(field))
        values.set(field, {
          field,
          value: valueAt(snapshot.data, field),
          audience: snapshot.run.audience,
          capturedAt: snapshot.run.finishedAt ?? snapshot.run.createdAt,
        });
  }
  return [...values.values()].sort((a, b) => a.field.localeCompare(b.field));
}

export function displayContactValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export async function getContactDetail(id: string) {
  const account = await db.connection.findUnique({
    where: { provider: "salesforce" },
    select: { externalId: true },
  });
  if (!account?.externalId) return null;
  const orgId = account.externalId;
  let person = await db.person.findFirst({
    where: { orgId, OR: [{ id }, { salesforceId: id }] },
  });
  if (!person) return null;
  if (person.mergedIntoId)
    person = await db.person.findUniqueOrThrow({
      where: { id: person.mergedIntoId },
    });
  const aliases = await db.person.findMany({
    where: { orgId, mergedIntoId: person.id },
    select: { id: true },
  });
  const personIds = [person.id, ...aliases.map((p) => p.id)];
  const salesforceId = person.salesforceId;
  const knownEmails = await db.personEmail.findMany({
    where: { personId: { in: personIds } },
  });
  const snapshots = await db.audienceMember.findMany({
    where: { personId: { in: personIds }, run: { status: "completed" } },
    orderBy: { run: { createdAt: "desc" } },
    include: {
      run: {
        select: {
          id: true,
          audienceId: true,
          orgId: true,
          fields: true,
          createdAt: true,
          finishedAt: true,
          audience: { select: { id: true, name: true } },
        },
      },
    },
  });

  const audienceIds = [...new Set(snapshots.map((row) => row.run.audienceId))];
  const emails = [
    ...new Set(
      [
        person.email,
        ...knownEmails.map((e) => e.email),
        ...snapshots
          .map((row) => row.normalizedEmail)
          .filter((email): email is string => Boolean(email)),
      ].filter((email): email is string => Boolean(email)),
    ),
  ];
  const [
    latestRuns,
    campaigns,
    suppressions,
    suppressionEvents,
    unsubscribeEvents,
    deliveryIssues,
    resubscriptions,
    salesforce,
    imports,
    latestConsent,
  ] = await Promise.all([
    db.pullRun.findMany({
      where: { audienceId: { in: audienceIds }, status: "completed" },
      orderBy: [{ audienceId: "asc" }, { createdAt: "desc" }],
      distinct: ["audienceId"],
      select: { id: true, audienceId: true },
    }),
    db.campaignRecipient.findMany({
      where: { personId: { in: personIds } },
      orderBy: { updatedAt: "desc" },
      include: {
        send: {
          select: {
            id: true,
            status: true,
            serviceNotice: true,
            subject: true,
            fromName: true,
            fromEmail: true,
            createdAt: true,
            updatedAt: true,
            finishedAt: true,
            campaign: { select: { id: true, name: true } },
          },
        },
      },
    }),
    emails.length
      ? db.suppression.findMany({
          where: { email: { in: emails } },
          orderBy: { createdAt: "desc" },
        })
      : [],
    db.suppressionEvent.findMany({
      where: {
        OR: [
          ...(salesforceId ? [{ salesforceId, orgId }] : []),
          ...(emails.length ? [{ email: { in: emails } }] : []),
        ],
      },
      orderBy: { recordedAt: "desc" },
      take: 100,
    }),
    emails.length
      ? db.unsubscribeEvent.findMany({
          where: {
            orgId,
            OR: [
              ...(salesforceId ? [{ salesforceId }] : []),
              { email: { in: emails } },
            ],
          },
          orderBy: { discoveredAt: "desc" },
          take: 50,
        })
      : [],
    db.deliveryIssue.findMany({
      where: {
        OR: [
          ...(salesforceId
            ? [{ salesforceId, delivery: { audience: { orgId } } }]
            : []),
          { email: { in: emails }, delivery: { audience: { orgId } } },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: {
        delivery: {
          select: {
            id: true,
            listName: true,
            audience: { select: { id: true, name: true } },
          },
        },
      },
    }),
    db.resubscribeMember.findMany({
      where: {
        OR: [
          ...(salesforceId ? [{ salesforceId, job: { orgId } }] : []),
          { email: { in: emails }, job: { orgId } },
        ],
      },
      orderBy: { processedAt: "desc" },
      take: 50,
      include: {
        job: { select: { id: true, name: true, createdAt: true } },
      },
    }),
    db.connection.findUnique({
      where: { provider: "salesforce" },
      select: { externalId: true, instanceUrl: true },
    }),
    db.audienceImport.findMany({
      where: {
        orgId,
        status: "committed",
        OR: personIds.map((personId) => ({
          rows: { array_contains: [{ personId }] },
        })),
      },
      orderBy: { committedAt: "desc" },
      take: 50,
      select: { id: true, name: true, committedAt: true, createdBy: true },
    }),
    person.email
      ? db.marketingResubscription.findFirst({
          where: { email: person.email, status: "completed" },
          orderBy: { consentAt: "desc" },
          select: { consentAt: true, createdAt: true },
        })
      : Promise.resolve(null),
  ]);

  const latestByAudience = new Map(
    latestRuns.map((run) => [run.audienceId, run.id]),
  );
  const audienceMemberships = [
    ...new Map(
      [...snapshots]
        .reverse()
        .map((snapshot) => [snapshot.run.audienceId, snapshot]),
    ).values(),
  ].map((snapshot) => ({
    id: snapshot.run.audience.id,
    name: snapshot.run.audience.name,
    current: latestByAudience.get(snapshot.run.audienceId) === snapshot.run.id,
    lastSeenAt: snapshot.run.finishedAt ?? snapshot.run.createdAt,
  }));
  const currentSuppression = suppressions.find(
    (row) =>
      row.email === person.email ||
      !latestConsent ||
      latestConsent.consentAt <= (row.occurredAt || row.createdAt) ||
      latestConsent.createdAt <= row.createdAt,
  );
  const activity = [
    ...imports.map((item) => ({
      id: `import:${item.id}`,
      at: item.committedAt!,
      type: "List import",
      title: item.name,
      detail: `Imported by ${item.createdBy}`,
    })),
    ...suppressionEvents.map((event) => ({
      id: `suppression:${event.id}`,
      at: event.recordedAt,
      type: "Consent",
      title: event.source.replaceAll("_", " "),
      detail: [event.direction.replaceAll("_", " "), event.status]
        .filter(Boolean)
        .join(" · "),
    })),
    ...unsubscribeEvents.map((event) => ({
      id: `unsubscribe:${event.accountId}:${event.contactId}`,
      at: event.discoveredAt,
      type: "Unsubscribe",
      title: event.optOutSource || "Constant Contact",
      detail: event.status.replaceAll("_", " "),
    })),
    ...deliveryIssues.map((issue) => ({
      id: `delivery:${issue.deliveryId}:${issue.key}`,
      at: issue.createdAt,
      type: "Delivery issue",
      title: issue.reason,
      detail: `${issue.delivery.listName} · ${issue.delivery.audience.name}${issue.detail ? ` · ${issue.detail}` : ""}`,
    })),
    ...resubscriptions.map((member) => ({
      id: `resubscribe:${member.jobId}:${member.email}`,
      at: member.processedAt ?? member.job.createdAt,
      type: "Resubscription",
      title: member.job.name,
      detail: member.status.replaceAll("_", " "),
    })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 100);

  return {
    id: person.id,
    salesforceId,
    name:
      [person.firstName, person.lastName].filter(Boolean).join(" ") ||
      "Unnamed contact",
    email: person.email,
    normalizedEmail: person.email,
    optedOut: person.optedOut,
    unavailable: person.unavailable,
    orgId: person.orgId,
    capturedAt: person.updatedAt,
    firstSeenAt: person.createdAt,
    historicalEmails: emails,
    fields: contactFieldValues(snapshots),
    audiences: audienceMemberships,
    campaigns,
    suppressions,
    currentSuppression,
    activity,
    salesforceUrl:
      salesforceId &&
      salesforce?.externalId === person.orgId &&
      salesforce.instanceUrl
        ? `${salesforce.instanceUrl}/lightning/r/Contact/${salesforceId}/view`
        : null,
  };
}
