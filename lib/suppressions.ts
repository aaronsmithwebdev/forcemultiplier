import { Prisma } from "@prisma/client";
import { db } from "./db";
import { normalizedEmail } from "./email";
import { AppError, publicError } from "./errors";
import { connection, providerRequest, SF_VERSION } from "./providers";
import { hash } from "./security";
import { quote, sfId } from "./soql";
import { marketingConsentReadiness } from "./consent-readiness";
import {
  deleteMailgunUnsubscribe,
  mailgunStatus,
  marketingDomainsFrom,
} from "./mailgun";

const SYNC_ID = "salesforce";
const TO_FORCE_MULTIPLIER = "salesforce_to_forcemultiplier";
const TO_SALESFORCE = "forcemultiplier_to_salesforce";
const SALESFORCE_RESUBSCRIBE = "salesforce_resubscribe";
const MARKETING_SUPPRESSION_KINDS = [
  "global_unsubscribe",
  "marketing_unsubscribe",
];

type SyncCursor = {
  cursor: Date | null;
  scanCursor: string | null;
  scanUntil: Date | null;
};

type SalesforceContact = {
  Id: string;
  Email?: string | null;
  HasOptedOutOfEmail: boolean;
  SystemModstamp?: string;
};

async function salesforceAccount() {
  const account = await connection("salesforce");
  if (!account.tokens || !account.externalId)
    throw new AppError("Connect Salesforce before enabling opt-out sync.", 409);
  return account;
}

export async function validateSalesforceOptOutField() {
  const description = await providerRequest(
    "salesforce",
    `/services/data/${SF_VERSION}/sobjects/Contact/describe`,
  );
  const field = Array.isArray(description?.fields)
    ? description.fields.find((item: any) => item.name === "HasOptedOutOfEmail")
    : null;
  if (!field || field.type !== "boolean" || field.updateable !== true)
    throw new AppError(
      "The connected Salesforce user cannot update Contact.HasOptedOutOfEmail. Grant field edit access, then try again.",
      403,
    );
}

export async function suppressionState(search = "") {
  const query = search.trim().toLowerCase().slice(0, 254);
  const suppressionWhere = query ? { email: { contains: query } } : undefined;
  const eventWhere = query ? { email: { contains: query } } : undefined;
  const [total, recentSuppressions, recentEvents, sync, grouped, consent] =
    await Promise.all([
      db.suppression.count(),
      db.suppression.findMany({
        where: suppressionWhere,
        orderBy: { createdAt: "desc" },
        take: 25,
        select: {
          email: true,
          kind: true,
          source: true,
          sourceRef: true,
          occurredAt: true,
          createdAt: true,
        },
      }),
      db.suppressionEvent.findMany({
        where: eventWhere,
        orderBy: { recordedAt: "desc" },
        take: 50,
        select: {
          id: true,
          email: true,
          direction: true,
          source: true,
          sourceRef: true,
          occurredAt: true,
          recordedAt: true,
          salesforceId: true,
          campaignId: true,
          campaignName: true,
          subject: true,
          providerMessageId: true,
          status: true,
          attempts: true,
          error: true,
          processedAt: true,
        },
      }),
      db.salesforceSuppressionSync.findUnique({ where: { id: SYNC_ID } }),
      db.suppressionEvent.groupBy({
        by: ["direction", "status"],
        _count: { _all: true },
      }),
      marketingConsentReadiness(),
    ]);
  return {
    total,
    consent,
    recentSuppressions,
    recentEvents,
    sync: {
      enabled: sync?.enabled ?? false,
      field: "Contact.HasOptedOutOfEmail",
      scanning: !!sync?.scanCursor,
      lastRunAt: sync?.lastRunAt,
      lastCompletedAt: sync?.lastCompletedAt,
      error: sync?.error,
      schedulerReady: Boolean(process.env.CRON_SECRET),
      counts: Object.fromEntries(
        grouped.map((row) => [
          `${row.direction}:${row.status}`,
          row._count._all,
        ]),
      ),
    },
  };
}

export async function importSuppressions(
  values: string[],
  sourceRef: string,
  userId: string,
) {
  const emails = [
    ...new Set(values.map(normalizedEmail).filter(Boolean)),
  ] as string[];
  if (!emails.length)
    throw new AppError("This upload contains no valid emails.");
  const recordedAt = new Date();
  const [suppressions] = await db.$transaction([
    db.suppression.createMany({
      data: emails.map((email) => ({
        email,
        source: "csv_import",
        sourceRef,
        createdBy: userId,
      })),
      skipDuplicates: true,
    }),
    db.suppression.updateMany({
      where: { email: { in: emails } },
      data: { revision: { increment: 1 } },
    }),
    db.suppressionEvent.createMany({
      data: emails.map((email) => ({
        dedupeKey: `csv:${hash(`${sourceRef}\0${email}`)}`,
        email,
        direction: "import_to_forcemultiplier",
        source: "csv_import",
        sourceRef,
        recordedAt,
        processedAt: recordedAt,
      })),
      skipDuplicates: true,
    }),
    // A partial CSV upload must not retain an earlier baseline confirmation.
    db.salesforceSuppressionSync.updateMany({
      where: { id: SYNC_ID },
      data: { baselineConfirmedAt: null, baselineConfirmedBy: null },
    }),
  ]);
  return {
    submitted: emails.length,
    added: suppressions.count,
    existing: emails.length - suppressions.count,
  };
}

export async function confirmConsentBaseline(
  confirmed: boolean,
  userId: string,
) {
  const account = confirmed ? await salesforceAccount() : null;
  const result = await db.salesforceSuppressionSync.updateMany({
    where: {
      id: SYNC_ID,
      ...(account ? { enabled: true, orgId: account.externalId } : {}),
    },
    data: {
      baselineConfirmedAt: confirmed ? new Date() : null,
      baselineConfirmedBy: confirmed ? userId : null,
    },
  });
  if (confirmed && !result.count)
    throw new AppError(
      "Enable opt-out sync for the connected Salesforce org first.",
      409,
    );
  return { ok: true };
}

export async function setSalesforceSuppressionSync(enabled: boolean) {
  if (!enabled) {
    await db.salesforceSuppressionSync.upsert({
      where: { id: SYNC_ID },
      create: { id: SYNC_ID },
      update: { enabled: false },
    });
    return suppressionState();
  }
  const account = await salesforceAccount();
  await validateSalesforceOptOutField();
  const current = await db.salesforceSuppressionSync.findUnique({
    where: { id: SYNC_ID },
  });
  const sameOrg = current?.orgId === account.externalId;
  await db.salesforceSuppressionSync.upsert({
    where: { id: SYNC_ID },
    create: {
      id: SYNC_ID,
      enabled: true,
      orgId: account.externalId,
    },
    update: {
      enabled: true,
      orgId: account.externalId,
      ...(sameOrg
        ? {}
        : {
            cursor: null,
            scanCursor: null,
            scanUntil: null,
            lastCompletedAt: null,
            baselineConfirmedAt: null,
            baselineConfirmedBy: null,
          }),
      error: null,
    },
  });
  return suppressionState();
}

export function salesforceOptOutQuery(cursor: Date | null, boundary: Date) {
  return [
    "SELECT Id, Email, HasOptedOutOfEmail, SystemModstamp FROM Contact",
    "WHERE HasOptedOutOfEmail = true",
    `AND SystemModstamp <= ${boundary.toISOString()}`,
    ...(cursor ? [`AND SystemModstamp > ${cursor.toISOString()}`] : []),
    "ORDER BY SystemModstamp, Id",
  ].join(" ");
}

export function salesforceOptOutRows(
  records: SalesforceContact[],
  orgId: string,
  recordedAt: Date,
) {
  const suppressions: Prisma.SuppressionCreateManyInput[] = [];
  const events: Prisma.SuppressionEventCreateManyInput[] = [];
  for (const record of records) {
    const occurredAt = new Date(record.SystemModstamp || "");
    if (
      !sfId(record.Id) ||
      record.HasOptedOutOfEmail !== true ||
      Number.isNaN(occurredAt.getTime())
    )
      throw new AppError(
        "Salesforce returned an invalid Contact opt-out record.",
        502,
      );
    const email = normalizedEmail(record.Email);
    if (email)
      suppressions.push({
        email,
        source: "salesforce",
        sourceRef: record.Id,
        occurredAt,
      });
    events.push({
      dedupeKey: `sf_in:${orgId}:${record.Id}:${email ?? "no-email"}:${occurredAt.toISOString()}`,
      orgId,
      email,
      direction: TO_FORCE_MULTIPLIER,
      source: "salesforce",
      sourceRef: record.Id,
      occurredAt,
      recordedAt,
      salesforceId: record.Id,
      status: email ? "recorded" : "invalid_email",
      error: email
        ? null
        : "The opted-out Salesforce Contact has no valid email address.",
      processedAt: recordedAt,
    });
  }
  return { suppressions, events };
}

function isExpiredQueryLocator(error: unknown) {
  return (
    error instanceof AppError && error.message.includes("INVALID_QUERY_LOCATOR")
  );
}

async function scanSalesforceOptOuts(
  initialSync: SyncCursor,
  orgId: string,
  guard: () => Promise<void>,
  deadline = Date.now() + 40_000,
) {
  let sync: SyncCursor = { ...initialSync };
  let recoveredCursor: Date | null = null;

  do {
    const boundary = sync.scanUntil ?? new Date();
    const path =
      sync.scanCursor ||
      `/services/data/${SF_VERSION}/query?q=${encodeURIComponent(
        salesforceOptOutQuery(recoveredCursor ?? sync.cursor, boundary),
      )}`;
    let page: any;
    try {
      page = await providerRequest(
        "salesforce",
        path,
        {},
        {
          externalId: orgId,
          timeoutMs: 25000,
        },
      );
    } catch (error) {
      if (sync.scanCursor && isExpiredQueryLocator(error)) {
        // Salesforce query locators expire after ~15 minutes; resume cleanly from the latest
        // recorded SystemModstamp (1s overlap is idempotent via dedupeKey/skipDuplicates).
        const latest = await db.suppressionEvent.findFirst({
          where: {
            orgId,
            direction: TO_FORCE_MULTIPLIER,
            occurredAt: { not: null, lte: boundary },
          },
          orderBy: { occurredAt: "desc" },
          select: { occurredAt: true },
        });
        const resumeAt = latest?.occurredAt
          ? new Date(latest.occurredAt.getTime() - 1000)
          : sync.cursor;
        recoveredCursor =
          sync.cursor && resumeAt && sync.cursor > resumeAt
            ? sync.cursor
            : resumeAt;
        sync = { ...sync, scanCursor: null, scanUntil: boundary };
        await db.salesforceSuppressionSync.update({
          where: { id: SYNC_ID },
          data: { scanCursor: null, scanUntil: boundary },
        });
        continue;
      }
      throw error;
    }
    if (
      !Array.isArray(page?.records) ||
      typeof page.done !== "boolean" ||
      (!page.done &&
        (typeof page.nextRecordsUrl !== "string" ||
          page.nextRecordsUrl === path))
    )
      throw new AppError(
        "Salesforce returned an incomplete opt-out page.",
        502,
      );

    const recordedAt = new Date();
    const { suppressions, events } = salesforceOptOutRows(
      page.records,
      orgId,
      recordedAt,
    );

    await guard();
    await db.$transaction([
      db.suppression.createMany({ data: suppressions, skipDuplicates: true }),
      db.suppression.updateMany({
        where: { email: { in: suppressions.map((row) => row.email) } },
        data: { revision: { increment: 1 } },
      }),
      db.suppressionEvent.createMany({ data: events, skipDuplicates: true }),
      db.salesforceSuppressionSync.update({
        where: { id: SYNC_ID },
        data: page.done
          ? {
              cursor: boundary,
              scanCursor: null,
              scanUntil: null,
              lastCompletedAt: recordedAt,
            }
          : { scanCursor: page.nextRecordsUrl, scanUntil: boundary },
      }),
    ]);

    if (page.done) {
      sync = { cursor: boundary, scanCursor: null, scanUntil: null };
      return { done: true, cursor: boundary };
    }
    sync = {
      ...sync,
      scanCursor: page.nextRecordsUrl,
      scanUntil: boundary,
    };
  } while (Date.now() < deadline);
  return { done: false, cursor: sync.cursor };
}

type ReconcileCandidate = {
  email: string;
  revision: number;
  kind: string;
  source: string;
  sourceRef: string | null;
  occurredAt: Date | null;
  createdAt: Date;
  writtenAt: Date | null;
  pendingOutbound: boolean;
  latestExternalOptOutAt: Date | null;
};

export function shouldClearSalesforceSuppression(
  candidate: ReconcileCandidate,
  contacts: SalesforceContact[],
) {
  if (!MARKETING_SUPPRESSION_KINDS.includes(candidate.kind))
    return { clear: false as const };
  if (contacts.some((record) => record.HasOptedOutOfEmail !== false))
    return { clear: false as const };

  let maxModstamp: Date | null = null;
  let latestContactId: string | null = candidate.sourceRef;
  for (const record of contacts) {
    if (!sfId(record.Id)) continue;
    const modstamp = record.SystemModstamp
      ? new Date(record.SystemModstamp)
      : null;
    if (modstamp && !Number.isNaN(modstamp.getTime())) {
      if (!maxModstamp || modstamp > maxModstamp) {
        maxModstamp = modstamp;
        latestContactId = record.Id;
      }
    } else if (!latestContactId) {
      latestContactId = record.Id;
    }
  }

  if (candidate.source === "salesforce") {
    if (
      candidate.latestExternalOptOutAt &&
      (!maxModstamp || candidate.latestExternalOptOutAt >= maxModstamp)
    )
      return { clear: false as const };
    return { clear: true as const, maxModstamp, latestContactId };
  }

  if (candidate.pendingOutbound || !candidate.writtenAt || !maxModstamp)
    return { clear: false as const };
  if (maxModstamp <= candidate.writtenAt) return { clear: false as const };
  if (
    candidate.latestExternalOptOutAt &&
    maxModstamp <= candidate.latestExternalOptOutAt
  )
    return { clear: false as const };

  return { clear: true as const, maxModstamp, latestContactId };
}

export async function reconcileSalesforceOptIns(
  rawEmails: string[],
  orgId: string,
  guard?: () => Promise<void>,
) {
  const uniqueEmails = [
    ...new Set(
      rawEmails
        .map((email) => normalizedEmail(email))
        .filter((email): email is string => Boolean(email)),
    ),
  ];
  if (!uniqueEmails.length) return { cleared: 0 };

  const candidates = await db.$queryRaw<ReconcileCandidate[]>(Prisma.sql`
    SELECT s.email, s.revision, s.kind, s.source, s."sourceRef", s."occurredAt", s."createdAt",
      (SELECT MAX(e."processedAt")
       FROM "forcemultiplier"."SuppressionEvent" e
       WHERE e.email = s.email
         AND e."orgId" = ${orgId}
         AND e.direction = ${TO_SALESFORCE}
         AND e."suppressionRevision" = s.revision
         AND e.status IN ('written', 'already_opted_out')
      ) AS "writtenAt",
      EXISTS (
        SELECT 1 FROM "forcemultiplier"."SuppressionEvent" e
        WHERE e.email = s.email
          AND e."orgId" = ${orgId}
          AND e.direction = ${TO_SALESFORCE}
          AND e."suppressionRevision" = s.revision
          AND e.status NOT IN ('written', 'already_opted_out', 'superseded')
      ) AS "pendingOutbound",
      (SELECT MAX(GREATEST(COALESCE(e."occurredAt", e."recordedAt"), e."recordedAt"))
       FROM "forcemultiplier"."SuppressionEvent" e
       WHERE e.email = s.email
         AND e.direction NOT IN (${TO_SALESFORCE}, ${TO_FORCE_MULTIPLIER}, ${SALESFORCE_RESUBSCRIBE})
      ) AS "latestExternalOptOutAt"
    FROM "forcemultiplier"."Suppression" s
    WHERE s.email IN (${Prisma.join(uniqueEmails)})
      AND s.kind IN (${Prisma.join(MARKETING_SUPPRESSION_KINDS)})
  `);
  if (!candidates.length) return { cleared: 0 };

  const liveRecords: SalesforceContact[] = [];
  for (let offset = 0; offset < candidates.length; offset += 100) {
    if (guard) await guard();
    liveRecords.push(
      ...(await querySalesforceEmails(
        candidates.slice(offset, offset + 100).map((row) => row.email),
        orgId,
      )),
    );
  }
  const matches = salesforceMatches(liveRecords);

  let marketingDomains: string[] | null = null;
  let cleared = 0;
  for (const candidate of candidates) {
    const decision = shouldClearSalesforceSuppression(
      candidate,
      matches.get(candidate.email) ?? [],
    );
    if (!decision.clear) continue;

    if (
      candidate.source === "mailgun" ||
      candidate.source === "mailgun_webhook"
    ) {
      if (marketingDomains === null) {
        const status = await mailgunStatus();
        marketingDomains = status.configured
          ? marketingDomainsFrom(status.domains)
          : [];
      }
      try {
        for (const domain of marketingDomains)
          await deleteMailgunUnsubscribe(candidate.email, domain);
      } catch (error) {
        console.warn(
          "Mailgun unsubscribe removal failed during Salesforce resubscribe",
          {
            email: candidate.email,
            error: publicError(error).error,
          },
        );
        continue;
      }
    }

    if (guard) await guard();
    const recordedAt = new Date();
    const occurredAt = decision.maxModstamp ?? recordedAt;
    const removed = await db.$transaction(async (tx) => {
      const deleted = await tx.suppression.deleteMany({
        where: {
          email: candidate.email,
          revision: candidate.revision,
          kind: { in: MARKETING_SUPPRESSION_KINDS },
        },
      });
      if (!deleted.count) return false;
      if (candidate.source === "salesforce")
        await tx.suppressionEvent.updateMany({
          where: {
            orgId,
            email: candidate.email,
            direction: TO_SALESFORCE,
            source: "salesforce",
            suppressionRevision: candidate.revision,
            status: {
              in: ["queued", "pending", "failed", "ambiguous", "unmatched"],
            },
          },
          data: {
            status: "superseded",
            error: null,
            processedAt: recordedAt,
          },
        });
      await tx.suppressionEvent.createMany({
        data: [
          {
            dedupeKey: `sf_resub:${orgId}:${candidate.email}:${candidate.revision}:${occurredAt.toISOString()}`,
            orgId,
            suppressionRevision: candidate.revision,
            email: candidate.email,
            kind: candidate.kind,
            direction: SALESFORCE_RESUBSCRIBE,
            source: "salesforce",
            sourceRef: decision.latestContactId,
            occurredAt,
            recordedAt,
            salesforceId: decision.latestContactId,
            status: "cleared",
            processedAt: recordedAt,
          },
        ],
        skipDuplicates: true,
      });
      return true;
    });
    if (removed) cleared += 1;
  }
  return { cleared };
}

export function salesforceOptInQuery(cursor: Date, boundary: Date) {
  return [
    "SELECT Id, Email, HasOptedOutOfEmail, SystemModstamp FROM Contact",
    "WHERE HasOptedOutOfEmail = false",
    `AND SystemModstamp > ${cursor.toISOString()}`,
    `AND SystemModstamp <= ${boundary.toISOString()}`,
    "ORDER BY SystemModstamp, Id",
    "LIMIT 2000",
  ].join(" ");
}

async function scanSalesforceOptIns(
  cursor: Date,
  boundary: Date,
  orgId: string,
  guard: () => Promise<void>,
) {
  await guard();
  const page = await providerRequest(
    "salesforce",
    `/services/data/${SF_VERSION}/query?q=${encodeURIComponent(
      salesforceOptInQuery(cursor, boundary),
    )}`,
    {},
    { externalId: orgId, timeoutMs: 25000 },
  );
  if (!Array.isArray(page?.records))
    throw new AppError("Salesforce returned an incomplete opt-in page.", 502);
  if (!page.records.length) return;

  const ids: string[] = [];
  const emails: string[] = [];
  for (const record of page.records as SalesforceContact[]) {
    if (!sfId(record.Id) || record.HasOptedOutOfEmail !== false) continue;
    ids.push(record.Id);
    const email = normalizedEmail(record.Email);
    if (email) emails.push(email);
  }
  if (ids.length) {
    await guard();
    await db.$executeRaw(Prisma.sql`
      UPDATE "forcemultiplier"."Person"
      SET "optedOut" = false, "updatedAt" = NOW()
      WHERE "orgId" = ${orgId}
        AND "salesforceId" IN (${Prisma.join(ids)})
        AND "optedOut" = true
    `);
  }
  if (emails.length) await reconcileSalesforceOptIns(emails, orgId, guard);
}

type OutboundCandidate = {
  revision: number;
  email: string;
  source: string;
  sourceRef: string | null;
  occurredAt: Date | null;
  createdAt: Date;
  campaignId: string | null;
  campaignName: string | null;
  subject: string | null;
  providerMessageId: string | null;
};

async function queueOutbound(orgId: string) {
  const rows = await db.$queryRaw<OutboundCandidate[]>(Prisma.sql`
    SELECT s.email, s.revision, s.source, s."sourceRef", s."occurredAt", s."createdAt",
      origin."campaignId", origin."campaignName", origin.subject,
      origin."providerMessageId"
    FROM "forcemultiplier"."Suppression" s
    LEFT JOIN LATERAL (
      SELECT e.direction, e."orgId", e."campaignId", e."campaignName", e.subject, e."providerMessageId"
      FROM "forcemultiplier"."SuppressionEvent" e
      WHERE e.email = s.email AND e.direction NOT IN (${TO_SALESFORCE}, ${SALESFORCE_RESUBSCRIBE})
      ORDER BY e."recordedAt" DESC
      LIMIT 1
    ) origin ON TRUE
    WHERE s.kind <> 'hard_bounce'
      AND (origin.direction IS DISTINCT FROM 'salesforce_to_forcemultiplier' OR origin."orgId" IS DISTINCT FROM ${orgId})
      AND NOT EXISTS (
        SELECT 1 FROM "forcemultiplier"."MarketingResubscription" r
        WHERE r.email = s.email AND r.status <> 'completed'
          AND r."createdAt" >= s."createdAt"
          AND r."suppressionRevision" = s.revision
      )
      AND NOT EXISTS (
      SELECT 1 FROM "forcemultiplier"."SuppressionEvent" e
      WHERE e.email = s.email AND e."orgId" = ${orgId}
        AND e.direction = ${TO_SALESFORCE}
        AND e."recordedAt" >= s."createdAt"
        AND e."suppressionRevision" = s.revision
    )
    ORDER BY s."createdAt", s.email
    LIMIT 100
  `);
  if (!rows.length) return;
  await db.suppressionEvent.createMany({
    data: rows.map((row) => ({
      dedupeKey: `sf_out:${orgId}:${row.email}:${row.createdAt.toISOString()}:${row.revision}`,
      orgId,
      suppressionRevision: row.revision,
      email: row.email,
      direction: TO_SALESFORCE,
      source: row.source,
      sourceRef: row.sourceRef,
      occurredAt: row.occurredAt ?? row.createdAt,
      campaignId: row.campaignId,
      campaignName: row.campaignName,
      subject: row.subject,
      providerMessageId: row.providerMessageId,
      status: "queued",
    })),
    skipDuplicates: true,
  });
}

export function salesforceMatches(records: SalesforceContact[]) {
  const matches = new Map<string, SalesforceContact[]>();
  for (const record of records) {
    const email = normalizedEmail(record.Email);
    if (email) matches.set(email, [...(matches.get(email) ?? []), record]);
  }
  return matches;
}

async function querySalesforceEmails(emails: string[], orgId: string) {
  const query = `SELECT Id, Email, HasOptedOutOfEmail, SystemModstamp FROM Contact WHERE Email IN (${emails.map(quote).join(",")})`;
  const records: SalesforceContact[] = [];
  let cursor: string | undefined;
  do {
    const page = await providerRequest(
      "salesforce",
      cursor ||
        `/services/data/${SF_VERSION}/query?q=${encodeURIComponent(query)}`,
      {},
      { externalId: orgId, timeoutMs: 10000 },
    );
    if (!Array.isArray(page?.records) || typeof page.done !== "boolean")
      throw new AppError(
        "Salesforce returned an incomplete Contact page.",
        502,
      );
    records.push(...page.records);
    cursor = page.done ? undefined : page.nextRecordsUrl;
    if (!page.done && !cursor)
      throw new AppError("Salesforce Contact pagination did not advance.", 502);
  } while (cursor);
  return records;
}

async function matchOutbound(orgId: string) {
  const events = await db.suppressionEvent.findMany({
    where: {
      orgId,
      direction: TO_SALESFORCE,
      status: { in: ["queued", "ambiguous"] },
      email: { not: null },
      availableAt: { lte: new Date() },
    },
    orderBy: [
      { status: "desc" },
      { processedAt: "asc" },
      { recordedAt: "asc" },
    ],
    take: 100,
  });
  if (!events.length) return;
  const matches = salesforceMatches(
    await querySalesforceEmails(
      events.map((event) => event.email!),
      orgId,
    ),
  );
  const processedAt = new Date();
  await db.$transaction(
    events.map((event) => {
      const records = matches.get(event.email!) ?? [];
      const record =
        records.find((record) => record.HasOptedOutOfEmail === true) ??
        (records.length === 1 ? records[0] : null);
      return db.suppressionEvent.update({
        where: { id: event.id },
        data: !record
          ? {
              status: records.length ? "ambiguous" : "unmatched",
              error: records.length
                ? "Multiple Salesforce Contacts share this email address."
                : "No Salesforce Contact matched this email address.",
              processedAt,
            }
          : record.HasOptedOutOfEmail
            ? {
                status: "already_opted_out",
                salesforceId: record.Id,
                error: null,
                processedAt,
              }
            : {
                status: "pending",
                salesforceId: record.Id,
                error: null,
                processedAt: null,
              },
      });
    }),
  );
}

function failedEvent(event: { id: string; attempts: number }, error: string) {
  const delayMinutes = Math.min(24 * 60, 2 ** event.attempts * 5);
  return db.suppressionEvent.update({
    where: { id: event.id },
    data: {
      status: "failed",
      attempts: { increment: 1 },
      availableAt: new Date(Date.now() + delayMinutes * 60000),
      error: error.slice(0, 1000),
      processedAt: new Date(),
    },
  });
}

async function writeOutbound(orgId: string, guard: () => Promise<void>) {
  const events = await db.suppressionEvent.findMany({
    where: {
      orgId,
      direction: TO_SALESFORCE,
      status: { in: ["pending", "failed"] },
      salesforceId: { not: null },
      attempts: { lt: 8 },
      availableAt: { lte: new Date() },
    },
    orderBy: { recordedAt: "asc" },
    take: 100,
  });
  if (!events.length) return;
  const result = await providerRequest(
    "salesforce",
    `/services/data/${SF_VERSION}/composite/sobjects`,
    {
      method: "PATCH",
      body: JSON.stringify({
        allOrNone: false,
        records: events.map((event) => ({
          attributes: { type: "Contact" },
          Id: event.salesforceId,
          HasOptedOutOfEmail: true,
        })),
      }),
    },
    { externalId: orgId, beforeRequest: guard, timeoutMs: 12000 },
  );
  if (!Array.isArray(result) || result.length !== events.length)
    throw new AppError("Salesforce returned an incomplete opt-out write.", 502);
  await db.$transaction(
    events.map((event, index) => {
      const item = result[index];
      return item?.success
        ? db.suppressionEvent.update({
            where: { id: event.id },
            data: {
              status: "written",
              attempts: { increment: 1 },
              error: null,
              processedAt: new Date(),
            },
          })
        : failedEvent(
            event,
            (Array.isArray(item?.errors) ? item.errors : [])
              .map(
                (error: any) =>
                  `${error.statusCode || "ERROR"}: ${error.message || "Update failed"}`,
              )
              .join(" ") || "Salesforce rejected the Contact opt-out.",
          );
    }),
  );
}

export async function retrySalesforceSuppressionEvents() {
  const sync = await db.salesforceSuppressionSync.findUnique({
    where: { id: SYNC_ID },
  });
  if (!sync?.enabled || !sync.orgId)
    throw new AppError("Enable Salesforce opt-out sync first.", 409);
  const result = await db.suppressionEvent.updateMany({
    where: {
      orgId: sync.orgId,
      direction: TO_SALESFORCE,
      status: { in: ["failed", "unmatched", "ambiguous"] },
    },
    data: {
      status: "queued",
      salesforceId: null,
      attempts: 0,
      availableAt: new Date(),
      error: null,
      processedAt: null,
    },
  });
  return { retried: result.count };
}

export async function runSalesforceSuppressionSync() {
  const lease = new Date(Date.now() + 90_000);
  const acquired = await db.salesforceSuppressionSync.updateMany({
    where: {
      id: SYNC_ID,
      enabled: true,
      orgId: { not: null },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
    },
    data: { leaseUntil: lease, lastRunAt: new Date(), error: null },
  });
  if (!acquired.count) return { ran: false };
  try {
    const sync = await db.salesforceSuppressionSync.findUniqueOrThrow({
      where: { id: SYNC_ID },
    });
    const account = await salesforceAccount();
    if (account.externalId !== sync.orgId)
      throw new AppError(
        "The connected Salesforce org changed. Disable and re-enable opt-out sync.",
        409,
      );
    const guard = async () => {
      const current = await db.salesforceSuppressionSync.findUnique({
        where: { id: SYNC_ID },
      });
      if (
        !current?.enabled ||
        current.orgId !== sync.orgId ||
        current.leaseUntil?.getTime() !== lease.getTime() ||
        lease.getTime() - Date.now() < 15000
      )
        throw new AppError("Opt-out sync lease expired. Run sync again.", 409);
    };
    const previousCursor = sync.cursor;
    const scan = await scanSalesforceOptOuts(sync, sync.orgId!, guard);
    if (
      previousCursor &&
      scan.done &&
      scan.cursor &&
      scan.cursor > previousCursor
    )
      await scanSalesforceOptIns(
        previousCursor,
        scan.cursor,
        sync.orgId!,
        guard,
      );
    await queueOutbound(sync.orgId!);
    await matchOutbound(sync.orgId!);
    await writeOutbound(sync.orgId!, guard);
    await db.salesforceSuppressionSync.updateMany({
      where: { id: SYNC_ID, leaseUntil: lease },
      data: { leaseUntil: null },
    });
    return { ran: true };
  } catch (error) {
    await db.salesforceSuppressionSync.updateMany({
      where: { id: SYNC_ID, leaseUntil: lease },
      data: { leaseUntil: null, error: publicError(error).error },
    });
    throw error;
  }
}
