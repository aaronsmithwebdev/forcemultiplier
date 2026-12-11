import {
  contactId,
  csvFieldValue,
  type FieldBackfill,
} from "./mirror-field-input";
import { lockPeople, saveSalesforcePeople } from "./people";
import { randomUUID } from "node:crypto";
import { Prisma, type ContactMirrorSync } from "@prisma/client";
import { z } from "zod";
import { db } from "./db";
import { normalizedEmail } from "./email";
import { AppError, publicError } from "./errors";
import { connection, providerRequest, SF_VERSION } from "./providers";
import {
  CORE_CONTACT_FIELDS,
  mirrorExclusionFieldAllowed,
  mirrorFieldAllowed,
  mirrorFormulaDefinitions,
} from "./contact-mirror-fields";
import {
  buildContactCondition,
  buildContactQuery,
  type QueryGroup,
} from "./query-builder";
import { describe } from "./salesforce";
import { sfId, validateQuery } from "./soql";
import { reconcileSalesforceOptIns } from "./suppressions";

const SYNC_ID = "salesforce";
const DAY = 86_400_000;
const MINUTE = 60_000;
const SYNC_INTERVAL = 5 * MINUTE;
const LEASE = 90_000;
// ponytail: Bulk delete days above this limit require a full rebuild; add adaptive time windows if this occurs.
const MAX_DELETIONS = 2000;
const EMPTY_EXCLUSIONS: QueryGroup = { conjunction: "AND", items: [] };
const filterSchema = z.object({
  field: z.string().max(100),
  type: z.string().max(40),
  operator: z.string().max(40),
  value: z.string().max(200),
  conjunction: z.enum(["AND", "OR"]),
});
const groupSchema: z.ZodType<QueryGroup> = z.lazy(() =>
  z.object({
    conjunction: z.enum(["AND", "OR"]),
    items: z.array(z.union([filterSchema, groupSchema])).max(20),
  }),
);

type SalesforceContact = {
  Id: unknown;
  Email?: unknown;
  FirstName?: unknown;
  LastName?: unknown;
  HasOptedOutOfEmail: unknown;
  SystemModstamp: unknown;
  [field: string]: unknown;
};

function selectedFields(value: Prisma.JsonValue): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 30 ||
    value.some(
      (name) =>
        typeof name !== "string" ||
        !/^[A-Za-z][A-Za-z0-9_]*$/.test(name) ||
        CORE_CONTACT_FIELDS.includes(name),
    ) ||
    new Set(value).size !== value.length
  )
    throw new AppError(
      "The Contact mirror field selection is invalid. Pause and review it.",
      409,
    );
  return value as string[];
}

function selectedExclusions(value: Prisma.JsonValue): QueryGroup {
  const rules = groupSchema.safeParse(value);
  if (!rules.success)
    throw new AppError(
      "The Contact mirror exclusions are invalid. Pause and review them.",
      409,
    );
  try {
    buildContactQuery(rules.data);
  } catch {
    throw new AppError(
      "The Contact mirror exclusions are invalid. Pause and review them.",
      409,
    );
  }
  return rules.data;
}

function exclusionFields(group: QueryGroup): string[] {
  return group.items.flatMap((item) =>
    "items" in item ? exclusionFields(item) : [item.field],
  );
}

function formulaSnapshot(
  fields: string[],
  exclusions: QueryGroup,
  metadata: Awaited<ReturnType<typeof describe>>,
) {
  const excluded = exclusionFields(exclusions);
  for (const name of excluded) {
    const field = metadata.fields.find((item) => item.name === name);
    if (!field || !mirrorExclusionFieldAllowed(field, metadata.fields))
      throw new AppError(
        `Contact field ${name} cannot be used for mirror exclusions.`,
        409,
      );
  }
  try {
    return mirrorFormulaDefinitions([...fields, ...excluded], metadata.fields);
  } catch (error) {
    throw new AppError((error as Error).message, 409);
  }
}

function sameFormulaDefinitions(
  previous: Prisma.JsonValue | undefined,
  current: Record<string, string>,
) {
  return (
    previous !== null &&
    typeof previous === "object" &&
    !Array.isArray(previous) &&
    Object.keys(previous).length === Object.keys(current).length &&
    Object.entries(current).every(
      ([name, formula]) => previous[name] === formula,
    )
  );
}

export function mirrorContactRow(
  record: SalesforceContact,
  orgId: string,
  fields: string[] = [],
) {
  const stamp = new Date(String(record.SystemModstamp ?? ""));
  if (
    typeof record.Id !== "string" ||
    !sfId(record.Id) ||
    (record.Email != null &&
      (typeof record.Email !== "string" || record.Email.length > 254)) ||
    (record.FirstName != null &&
      (typeof record.FirstName !== "string" ||
        record.FirstName.length > 255)) ||
    (record.LastName != null &&
      (typeof record.LastName !== "string" || record.LastName.length > 255)) ||
    typeof record.HasOptedOutOfEmail !== "boolean" ||
    Number.isNaN(stamp.getTime())
  )
    throw new AppError(
      "Salesforce returned an invalid Contact record. The mirror did not advance.",
      502,
    );
  const email = (record.Email as string | null | undefined)?.trim() || null;
  const extraFields = Object.fromEntries(
    fields.map((name) => {
      const value = record[name];
      if (
        !Object.hasOwn(record, name) ||
        (value !== null &&
          typeof value !== "string" &&
          typeof value !== "boolean" &&
          !(typeof value === "number" && Number.isFinite(value))) ||
        (typeof value === "string" && value.length > 4096)
      )
        throw new AppError(
          "Salesforce returned an invalid selected Contact field. The mirror did not advance.",
          502,
        );
      return [name, value];
    }),
  );
  if (JSON.stringify(extraFields).length > 16_384)
    throw new AppError(
      "A selected Contact field is too large to mirror. The mirror did not advance.",
      502,
    );
  return {
    orgId,
    salesforceId: record.Id as string,
    email,
    normalizedEmail: normalizedEmail(email),
    firstName: (record.FirstName as string | null | undefined) ?? null,
    lastName: (record.LastName as string | null | undefined) ?? null,
    extraFields,
    optedOut: record.HasOptedOutOfEmail,
    systemModstamp: stamp,
  };
}

export async function contactMirrorState() {
  const row = await db.contactMirrorSync.findUnique({ where: { id: SYNC_ID } });
  // Status only. Contact addresses and provider records never leave this route.
  return row
    ? {
        enabled: row.enabled,
        orgId: row.orgId,
        phase: row.phase,
        backfill: row.phase === "backfill" ? row.backfill : null,
        fieldQuery:
          row.phase === "backfill"
            ? fieldQuery(
                row.backfill as FieldBackfill,
                selectedExclusions(row.exclusions),
              )
            : null,
        fields: selectedFields(row.fields),
        exclusions: selectedExclusions(row.exclusions),
        processed: row.processed,
        total: row.total,
        lastFullCount:
          row.phase === "excluded" && row.scanId ? null : row.lastFullCount,
        coveredThrough: row.cursor,
        deletedThrough: row.deletedThrough,
        nextCheckAt: row.phase === "waiting_deletions" ? row.dueAt : null,
        lastCompletedAt: row.lastCompletedAt,
        error: row.error,
        schedulerReady: Boolean(process.env.CRON_SECRET),
      }
    : {
        enabled: false,
        phase: "not_started",
        fields: [],
        exclusions: EMPTY_EXCLUSIONS,
        schedulerReady: Boolean(process.env.CRON_SECRET),
      };
}

export async function setContactMirrorExclusions(value: unknown) {
  const parsed = groupSchema.safeParse(value);
  if (!parsed.success)
    throw new AppError("Choose valid exclusion groups and conditions.");
  const rules = parsed.data;
  try {
    validateQuery(buildContactQuery(rules));
  } catch (error) {
    throw new AppError(
      error instanceof Error ? error.message : "Invalid exclusions.",
    );
  }
  const account = await connection("salesforce");
  if (!account.tokens || !account.externalId)
    throw new AppError(
      "Connect Salesforce before setting mirror exclusions.",
      409,
    );
  const current = await db.contactMirrorSync.findUnique({
    where: { id: SYNC_ID },
  });
  if (current?.orgId && current.orgId !== account.externalId)
    throw new AppError(
      "The Salesforce org changed. Review the existing mirror first.",
      409,
    );
  const metadata = await describe("Contact", account.externalId);
  function check(group: QueryGroup) {
    for (const item of group.items) {
      if ("items" in item) check(item);
      else {
        const field = metadata.fields.find(
          (candidate) => candidate.name === item.field,
        );
        if (
          !field ||
          !mirrorExclusionFieldAllowed(field, metadata.fields) ||
          field.type !== item.type
        )
          throw new AppError(
            `Contact field ${item.field} cannot be used for mirror exclusions.`,
          );
      }
    }
  }
  check(rules);
  let definitions: Record<string, string> | null = null;
  let configurationError: string | null = null;
  try {
    definitions = formulaSnapshot(
      current ? selectedFields(current.fields) : [],
      rules,
      metadata,
    );
  } catch (error) {
    configurationError = (error as Error).message;
  }
  if (
    current &&
    JSON.stringify(selectedExclusions(current.exclusions)) ===
      JSON.stringify(rules) &&
    definitions !== null &&
    sameFormulaDefinitions(current.formulaDefinitions, definitions)
  )
    return contactMirrorState();
  const condition = buildContactCondition(rules);
  if (condition)
    await Promise.all(
      [`(${condition})`, `(NOT (${condition}))`].map((where) =>
        providerRequest(
          "salesforce",
          `/services/data/${SF_VERSION}/query?q=${encodeURIComponent(`SELECT Id FROM Contact WHERE ${where} LIMIT 1`)}`,
          {},
          { externalId: account.externalId! },
        ),
      ),
    );
  if (!current) {
    await db.contactMirrorSync.create({
      data: {
        id: SYNC_ID,
        orgId: account.externalId,
        exclusions: rules as Prisma.InputJsonValue,
        formulaDefinitions: definitions ?? Prisma.DbNull,
        error: configurationError,
      },
    });
  } else {
    const updated = await db.contactMirrorSync.updateMany({
      where: { id: SYNC_ID, orgId: account.externalId, enabled: false },
      data: {
        exclusions: rules as Prisma.InputJsonValue,
        formulaDefinitions: definitions ?? Prisma.DbNull,
        phase: "bootstrap",
        backfill: Prisma.DbNull,
        cursor: null,
        deletedThrough: null,
        scanUntil: null,
        queryCursor: null,
        scanId: null,
        processed: 0,
        total: 0,
        lastFullCount: null,
        lastCompletedAt: null,
        dueAt: new Date(),
        error: configurationError,
        leaseUntil: null,
      },
    });
    if (!updated.count)
      throw new AppError("Pause the mirror before changing exclusions.", 409);
  }
  return contactMirrorState();
}

export async function setContactMirrorFields(fields: string[]) {
  if (
    fields.length > 30 ||
    new Set(fields).size !== fields.length ||
    fields.some((name) => !/^[A-Za-z][A-Za-z0-9_]*$/.test(name))
  )
    throw new AppError("Select up to 30 distinct Contact fields.");
  const account = await connection("salesforce");
  if (!account.tokens || !account.externalId)
    throw new AppError(
      "Connect Salesforce before choosing Contact fields.",
      409,
    );
  const metadata = await describe("Contact", account.externalId);
  for (const name of fields) {
    const field = metadata.fields.find((item) => item.name === name);
    if (!field || !mirrorFieldAllowed(field, metadata.fields))
      throw new AppError(
        `Contact field ${name} cannot be mirrored. Choose a supported Contact field.`,
      );
  }
  const current = await db.contactMirrorSync.findUnique({
    where: { id: SYNC_ID },
  });
  if (current?.orgId && current.orgId !== account.externalId)
    throw new AppError(
      "The Salesforce org changed. Review the existing mirror first.",
      409,
    );
  let definitions: Record<string, string> | null = null;
  let configurationError: string | null = null;
  try {
    definitions = formulaSnapshot(
      fields,
      current ? selectedExclusions(current.exclusions) : EMPTY_EXCLUSIONS,
      metadata,
    );
  } catch (error) {
    configurationError = (error as Error).message;
  }
  if (
    current &&
    JSON.stringify(selectedFields(current.fields)) === JSON.stringify(fields) &&
    definitions !== null &&
    sameFormulaDefinitions(current.formulaDefinitions, definitions)
  )
    return contactMirrorState();
  if (current?.phase === "backfill")
    throw new AppError(
      "Finish the pending field import before changing fields.",
      409,
    );
  // Deletions can lag after all Contact pages have already been committed.
  const readyForFields =
    current?.phase === "idle" ||
    current?.phase === "deletions" ||
    current?.phase === "waiting_deletions";
  if (
    current &&
    current.lastFullCount != null &&
    !readyForFields &&
    selectedFields(current.fields).every((name) => fields.includes(name))
  ) {
    throw new AppError(
      "Resume the mirror and finish the current sync cycle before adding fields.",
      409,
    );
  }
  if (
    readyForFields &&
    current?.lastFullCount != null &&
    current.cursor &&
    definitions
  ) {
    const previous = selectedFields(current.fields);
    const added = fields.filter((f) => !previous.includes(f));
    if (
      added.length &&
      previous.every((f) => fields.includes(f)) &&
      sameFormulaDefinitions(
        current.formulaDefinitions,
        formulaSnapshot(
          previous,
          selectedExclusions(current.exclusions),
          metadata,
        ),
      )
    ) {
      const types = Object.fromEntries(
        added.map((f) => [f, metadata.fields.find((m) => m.name === f)!.type]),
      );
      const updated = await db.contactMirrorSync.updateMany({
        where: {
          id: SYNC_ID,
          orgId: account.externalId,
          enabled: false,
          phase: current.phase,
          updatedAt: current.updatedAt,
        },
        data: {
          fields,
          formulaDefinitions: definitions,
          phase: "backfill",
          backfill: { id: randomUUID(), types },
          queryCursor: null,
          processed: 0,
          total: current.lastFullCount ?? 0,
          error: null,
          dueAt: new Date(),
        },
      });
      if (!updated.count)
        throw new AppError(
          "Pause the mirror and refresh before adding fields.",
          409,
        );
      return contactMirrorState();
    }
  }
  if (!current) {
    await db.contactMirrorSync.create({
      data: {
        id: SYNC_ID,
        orgId: account.externalId,
        fields,
        formulaDefinitions: definitions ?? Prisma.DbNull,
        error: configurationError,
      },
    });
  } else {
    await db.$transaction(
      async (tx) => {
        const updated = await tx.contactMirrorSync.updateMany({
          where: { id: SYNC_ID, orgId: account.externalId, enabled: false },
          data: {
            fields,
            formulaDefinitions: definitions ?? Prisma.DbNull,
            phase: "bootstrap",
            backfill: Prisma.DbNull,
            cursor: null,
            deletedThrough: null,
            scanUntil: null,
            queryCursor: null,
            scanId: null,
            processed: 0,
            total: 0,
            lastFullCount: null,
            lastCompletedAt: null,
            dueAt: new Date(),
            error: configurationError,
            leaseUntil: null,
          },
        });
        if (!updated.count)
          throw new AppError(
            "Pause the mirror before changing its fields.",
            409,
          );
        // shortcut: Clearing a very large mirror can exceed this transaction window; batch the purge if that occurs.
        await tx.$executeRaw`
          UPDATE "forcemultiplier"."ContactMirror"
          SET "extraFields" = '{}'::jsonb
          WHERE "orgId" = ${account.externalId} AND "extraFields" <> '{}'::jsonb
        `;
      },
      { timeout: 180_000 },
    );
  }
  return contactMirrorState();
}

export async function setContactMirrorEnabled(
  enabled: boolean,
  userId: string,
) {
  if (!enabled) {
    await db.contactMirrorSync.updateMany({
      where: { id: SYNC_ID },
      data: { enabled: false, leaseUntil: null },
    });
    return contactMirrorState();
  }
  const account = await connection("salesforce");
  if (!account.tokens || !account.externalId)
    throw new AppError(
      "Connect Salesforce before starting the Contact mirror.",
      409,
    );
  const current = await db.contactMirrorSync.findUnique({
    where: { id: SYNC_ID },
  });
  if (current?.orgId && current.orgId !== account.externalId)
    throw new AppError(
      "The Salesforce org changed. Review the existing mirror before starting a different org.",
      409,
    );
  const metadata = await describe("Contact", account.externalId);
  const definitions = formulaSnapshot(
    current ? selectedFields(current.fields) : [],
    current ? selectedExclusions(current.exclusions) : EMPTY_EXCLUSIONS,
    metadata,
  );
  const changed = !sameFormulaDefinitions(
    current?.formulaDefinitions,
    definitions,
  );
  await db.contactMirrorSync.upsert({
    where: { id: SYNC_ID },
    create: {
      id: SYNC_ID,
      enabled: true,
      orgId: account.externalId,
      enabledBy: userId,
      formulaDefinitions: definitions,
    },
    update: {
      enabled: true,
      enabledBy: userId,
      formulaDefinitions: definitions,
      ...(changed
        ? {
            phase: "bootstrap",
            backfill: Prisma.DbNull,
            cursor: null,
            deletedThrough: null,
            scanUntil: null,
            queryCursor: null,
            scanId: null,
            processed: 0,
            total: 0,
            lastFullCount: null,
            lastCompletedAt: null,
          }
        : {}),
      error: null,
      leaseUntil: null,
      dueAt: new Date(),
    },
  });
  return contactMirrorState();
}

export async function rebuildContactMirror() {
  const sync = await db.contactMirrorSync.findUnique({
    where: { id: SYNC_ID },
  });
  if (!sync?.enabled || !sync.orgId)
    throw new AppError("Enable the Contact mirror first.", 409);
  const account = await connection("salesforce");
  if (!account.tokens || account.externalId !== sync.orgId)
    throw new AppError(
      "Reconnect the original Salesforce org before rebuilding.",
      409,
    );
  const updated = await resetContactScan(sync);

  if (!updated.count)
    throw new AppError(
      "The Contact mirror is busy. Rebuild after the current step finishes.",
      409,
    );
  return contactMirrorState();
}

function resetContactScan(sync: ContactMirrorSync, lease?: Date) {
  return db.contactMirrorSync.updateMany({
    where: {
      id: SYNC_ID,
      enabled: true,
      orgId: sync.orgId,
      ...(lease
        ? { leaseUntil: lease }
        : { OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] }),
    },
    data: {
      phase: "bootstrap",
      backfill: Prisma.DbNull,
      cursor: null,
      deletedThrough: null,
      scanUntil: null,
      queryCursor: null,
      scanId: null,
      processed: 0,
      total: 0,
      lastFullCount: null,
      error: null,
      lastCompletedAt: null,
      leaseUntil: null,
      dueAt: new Date(),
    },
  });
}

async function recoverDeletionHistory(
  sync: ContactMirrorSync,
  lease: Date,
  reason: string,
) {
  const updated = await resetContactScan(sync, lease);
  if (updated.count)
    console.warn("Contact mirror scheduled a fresh scan", {
      reason,
      deletedThrough: sync.deletedThrough,
    });
  return { rebuilding: Boolean(updated.count) };
}

function minute(value: Date) {
  return new Date(Math.floor(value.getTime() / MINUTE) * MINUTE);
}
function contactQuery(
  phase: string,
  cursor: Date | null,
  boundary: Date,
  fields: string[],
  exclusions: QueryGroup,
) {
  const lower =
    phase === "changes" && cursor
      ? ` AND SystemModstamp >= ${new Date(cursor.getTime() - 2 * MINUTE).toISOString()}`
      : "";
  const excluded = buildContactCondition(exclusions);
  return `SELECT ${[...CORE_CONTACT_FIELDS, ...fields].join(", ")} FROM Contact WHERE SystemModstamp <= ${boundary.toISOString()}${lower}${excluded ? ` AND (NOT (${excluded}))` : ""} ORDER BY SystemModstamp, Id`;
}

function rowValues(
  rows: ReturnType<typeof mirrorContactRow>[],
  scanId: string | null,
) {
  return Prisma.join(
    rows.map(
      (r) => Prisma.sql`(
    ${r.orgId}, ${r.salesforceId}, ${r.email}, ${r.normalizedEmail},
    ${r.firstName}, ${r.lastName}, ${JSON.stringify(r.extraFields)}::jsonb, ${r.optedOut}, ${r.systemModstamp}, NOW(), NULL, ${scanId}
  )`,
    ),
  );
}

async function saveContactPage(
  sync: ContactMirrorSync,
  lease: Date,
  boundary: Date,
) {
  const scanId =
    sync.phase === "bootstrap" ? (sync.scanId ?? randomUUID()) : null;
  const fields = selectedFields(sync.fields);
  const exclusions = selectedExclusions(sync.exclusions);
  const path =
    sync.queryCursor ||
    `/services/data/${SF_VERSION}/query?q=${encodeURIComponent(contactQuery(sync.phase, sync.cursor, boundary, fields, exclusions))}`;
  const page = await providerRequest(
    "salesforce",
    path,
    { headers: { "Sforce-Query-Options": "batchSize=2000" } },
    { externalId: sync.orgId!, timeoutMs: 25000 },
  );
  if (
    !Array.isArray(page?.records) ||
    typeof page.done !== "boolean" ||
    (!page.done &&
      (typeof page.nextRecordsUrl !== "string" ||
        !page.nextRecordsUrl.startsWith(
          `/services/data/${SF_VERSION}/query/`,
        ) ||
        page.nextRecordsUrl === path)) ||
    !Number.isSafeInteger(page.totalSize) ||
    page.totalSize < 0
  )
    throw new AppError(
      "Salesforce returned an incomplete Contact page. The mirror did not advance.",
      502,
    );
  const pageRows: ReturnType<typeof mirrorContactRow>[] = page.records.map(
    (record: SalesforceContact) =>
      mirrorContactRow(record, sync.orgId!, fields),
  );
  const rows = pageRows.filter((row) => row.systemModstamp <= boundary);
  const deferred = pageRows.filter((row) => row.systemModstamp > boundary);
  const processed = sync.processed + pageRows.length;
  if (processed > page.totalSize || (page.done && processed !== page.totalSize))
    throw new AppError(
      "The Contact page count changed during extraction. Restart the mirror scan.",
      409,
    );
  await db.$transaction(async (tx) => {
    const owner = await tx.contactMirrorSync.updateMany({
      where: {
        id: SYNC_ID,
        enabled: true,
        orgId: sync.orgId,
        leaseUntil: lease,
      },
      data: page.done
        ? buildContactCondition(exclusions)
          ? {
              phase: "excluded",
              scanUntil: boundary,
              queryCursor: null,
              scanId,
              processed: 0,
              total: 0,
              lastFullCount:
                sync.phase === "bootstrap" ? processed : sync.lastFullCount,
              error: null,
              dueAt: new Date(),
              leaseUntil: null,
            }
          : sync.phase === "bootstrap"
            ? {
                phase: "changes",
                cursor: boundary,
                deletedThrough: boundary,
                scanUntil: null,
                queryCursor: null,
                scanId: null,
                processed: 0,
                total: 0,
                lastFullCount: processed,
                error: null,
                dueAt: new Date(),
                leaseUntil: null,
              }
            : {
                phase: "deletions",
                cursor: boundary,
                scanUntil: boundary,
                queryCursor: null,
                processed: 0,
                total: 0,
                error: null,
                dueAt: new Date(),
                leaseUntil: null,
              }
        : {
            scanUntil: boundary,
            queryCursor: page.nextRecordsUrl,
            scanId,
            processed,
            total: page.totalSize,
            error: null,
            dueAt: new Date(),
            leaseUntil: null,
          },
    });
    if (!owner.count || lease.getTime() <= Date.now())
      throw new AppError(
        "The Contact mirror lease expired. Retry this page.",
        409,
      );
    await lockPeople(tx, sync.orgId!);
    // Keep previously mirrored Contacts from being mistaken for deletions during a rebuild.
    if (scanId && deferred.length)
      await tx.$executeRaw(Prisma.sql`
        UPDATE "forcemultiplier"."ContactMirror" SET "lastSeenScan" = ${scanId}
        WHERE "orgId" = ${sync.orgId} AND "salesforceId" IN (${Prisma.join(deferred.map((row) => row.salesforceId))})
      `);
    const freshRows = rows.length
      ? await tx.$queryRaw<{ salesforceId: string }[]>(Prisma.sql`
      SELECT r.id AS "salesforceId" FROM (VALUES ${Prisma.join(rows.map((r) => Prisma.sql`(${r.salesforceId}, ${r.systemModstamp}::timestamp)`))}) r(id, stamp)
      LEFT JOIN "forcemultiplier"."Person" p ON p."orgId" = ${sync.orgId} AND p."salesforceId" = r.id
      WHERE p.id IS NULL OR p."updatedAt" <= r.stamp
    `)
      : [];
    const freshIds = new Set(freshRows.map((r) => r.salesforceId));
    await saveSalesforcePeople(
      sync.orgId!,
      rows
        .filter((r) => freshIds.has(r.salesforceId))
        .map((r) => ({
          Id: r.salesforceId,
          Email: r.email,
          FirstName: r.firstName,
          LastName: r.lastName,
          HasOptedOutOfEmail: r.optedOut,
        })),
      tx,
    );
    if (freshIds.size)
      await tx.$executeRaw(Prisma.sql`
      UPDATE "forcemultiplier"."Person" SET unavailable=false WHERE "orgId"=${sync.orgId} AND "salesforceId" IN (${Prisma.join([...freshIds])})
    `);
    for (let offset = 0; offset < rows.length; offset += 250)
      await tx.$executeRaw(Prisma.sql`
      INSERT INTO "forcemultiplier"."ContactMirror" (
        "orgId", "salesforceId", email, "normalizedEmail", "firstName", "lastName",
        "extraFields", "optedOut", "systemModstamp", "observedAt", "deletedAt", "lastSeenScan"
      ) VALUES ${rowValues(rows.slice(offset, offset + 250), scanId)}
      ON CONFLICT ("orgId", "salesforceId") DO UPDATE SET
        email = EXCLUDED.email, "normalizedEmail" = EXCLUDED."normalizedEmail",
        "firstName" = EXCLUDED."firstName", "lastName" = EXCLUDED."lastName",
        "extraFields" = EXCLUDED."extraFields",
        "optedOut" = EXCLUDED."optedOut", "systemModstamp" = EXCLUDED."systemModstamp",
        "observedAt" = EXCLUDED."observedAt", "deletedAt" = NULL,
        "lastSeenScan" = COALESCE(EXCLUDED."lastSeenScan", "ContactMirror"."lastSeenScan")
      WHERE EXCLUDED."systemModstamp" >= "ContactMirror"."systemModstamp"
    `);
    if (page.done && sync.phase === "bootstrap")
      await tx.$executeRaw`
        UPDATE "forcemultiplier"."ContactMirror" SET
          email = NULL, "normalizedEmail" = NULL, "firstName" = NULL,
          "lastName" = NULL, "extraFields" = '{}'::jsonb,
          "optedOut" = true, "deletedAt" = ${boundary},
          "observedAt" = NOW()
        WHERE "orgId" = ${sync.orgId} AND "lastSeenScan" IS DISTINCT FROM ${scanId}
          AND "deletedAt" IS NULL AND "systemModstamp" <= ${boundary}
      `;
    await tx.$executeRaw(Prisma.sql`
      UPDATE "forcemultiplier"."Person" p SET unavailable = true, email = NULL, "optedOut" = false
      FROM "forcemultiplier"."ContactMirror" c
      WHERE p."orgId" = ${sync.orgId} AND c."orgId"=p."orgId" AND c."salesforceId"=p."salesforceId"
        AND c."deletedAt" IS NOT NULL
        AND (NOT p.unavailable OR p.email IS NOT NULL OR p."optedOut")
    `);
  });
  if (sync.phase === "changes") {
    const optedInEmails = rows.flatMap((row) =>
      !row.optedOut && row.normalizedEmail ? [row.normalizedEmail] : [],
    );
    if (optedInEmails.length)
      await reconcileSalesforceOptIns(optedInEmails, sync.orgId!).catch(
        (error) =>
          console.warn("Contact mirror opt-in reconciliation failed", {
            error: publicError(error).error,
          }),
      );
  }
  if (deferred.length)
    console.warn(
      "Contact mirror deferred Contacts updated after the scan boundary",
      {
        phase: sync.phase,
        count: deferred.length,
        boundary: boundary.toISOString(),
        processed,
        total: page.totalSize,
      },
    );
  return {
    phase: sync.phase,
    processed,
    total: page.totalSize,
    done: page.done,
  };
}

async function saveExcludedPage(sync: ContactMirrorSync, lease: Date) {
  const boundary = sync.scanUntil!;
  const excluded = buildContactCondition(selectedExclusions(sync.exclusions));
  if (!excluded)
    throw new AppError(
      "The mirror exclusion rules changed. Rebuild the mirror.",
      409,
    );
  const lower =
    sync.scanId || !sync.cursor
      ? ""
      : ` AND SystemModstamp >= ${new Date(sync.cursor.getTime() - 2 * MINUTE).toISOString()}`;
  const path =
    sync.queryCursor ||
    `/services/data/${SF_VERSION}/query?q=${encodeURIComponent(`SELECT Id FROM Contact WHERE SystemModstamp <= ${boundary.toISOString()}${lower} AND (${excluded}) ORDER BY SystemModstamp, Id`)}`;
  const page = await providerRequest(
    "salesforce",
    path,
    { headers: { "Sforce-Query-Options": "batchSize=2000" } },
    { externalId: sync.orgId!, timeoutMs: 25000 },
  );
  if (
    !Array.isArray(page?.records) ||
    typeof page.done !== "boolean" ||
    (!page.done &&
      (typeof page.nextRecordsUrl !== "string" ||
        !page.nextRecordsUrl.startsWith(
          `/services/data/${SF_VERSION}/query/`,
        ) ||
        page.nextRecordsUrl === path)) ||
    !Number.isSafeInteger(page.totalSize) ||
    page.totalSize < 0
  )
    throw new AppError(
      "Salesforce returned an incomplete exclusion page. The mirror did not advance.",
      502,
    );
  const ids = page.records.map((record: { Id?: unknown }) => record?.Id);
  if (
    ids.some((id: unknown) => typeof id !== "string" || !sfId(id)) ||
    new Set(ids).size !== ids.length
  )
    throw new AppError(
      "Salesforce returned invalid exclusion IDs. The mirror did not advance.",
      502,
    );
  const processed = sync.processed + ids.length;
  if (processed > page.totalSize || (page.done && processed !== page.totalSize))
    throw new AppError(
      "The exclusion count changed during extraction. Restart the mirror scan.",
      409,
    );
  await db.$transaction(async (tx) => {
    const owner = await tx.contactMirrorSync.updateMany({
      where: {
        id: SYNC_ID,
        enabled: true,
        orgId: sync.orgId,
        leaseUntil: lease,
      },
      data: page.done
        ? sync.scanId
          ? {
              phase: "changes",
              cursor: boundary,
              deletedThrough: boundary,
              scanUntil: null,
              queryCursor: null,
              scanId: null,
              processed: 0,
              total: 0,
              error: null,
              dueAt: new Date(),
              leaseUntil: null,
            }
          : {
              phase: "deletions",
              cursor: boundary,
              scanUntil: boundary,
              queryCursor: null,
              processed: 0,
              total: 0,
              error: null,
              dueAt: new Date(),
              leaseUntil: null,
            }
        : {
            queryCursor: page.nextRecordsUrl,
            processed,
            total: page.totalSize,
            error: null,
            dueAt: new Date(),
            leaseUntil: null,
          },
    });
    if (!owner.count || lease.getTime() <= Date.now())
      throw new AppError(
        "The mirror lease expired. Retry this exclusion page.",
        409,
      );
    if (ids.length)
      await tx.$executeRaw(Prisma.sql`
      UPDATE "forcemultiplier"."Person" SET unavailable = true WHERE "orgId"=${sync.orgId} AND "salesforceId" IN (${Prisma.join(ids as string[])})
    `);
    if (ids.length)
      await tx.$executeRaw(Prisma.sql`
        DELETE FROM "forcemultiplier"."ContactMirror"
        WHERE "orgId" = ${sync.orgId} AND "salesforceId" IN (${Prisma.join(ids as string[])})
          AND "systemModstamp" <= ${boundary}
      `);
  });
  return {
    phase: "excluded",
    processed,
    total: page.totalSize,
    done: page.done,
  };
}

async function saveDeletedWindow(sync: ContactMirrorSync, lease: Date) {
  const start = minute(sync.deletedThrough!);
  if (Date.now() - start.getTime() > 14 * DAY)
    return recoverDeletionHistory(sync, lease, "Deletion checkpoint expired");
  const end = new Date(
    Math.min(start.getTime() + DAY, minute(sync.scanUntil!).getTime()),
  );
  if (end <= start)
    throw new AppError("Contact deletion coverage did not advance.", 409);
  const path = `/services/data/${SF_VERSION}/sobjects/Contact/deleted/?start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}`;
  const page = await providerRequest(
    "salesforce",
    path,
    {},
    { externalId: sync.orgId!, timeoutMs: 25000 },
  );
  const through = new Date(page?.latestDateCovered ?? "");
  const earliest = new Date(page?.earliestDateAvailable ?? "");
  if (
    !Array.isArray(page?.deletedRecords) ||
    Number.isNaN(through.getTime()) ||
    through > end ||
    Number.isNaN(earliest.getTime())
  )
    throw new AppError(
      "Salesforce returned an unreadable deletion history. The mirror will retry automatically.",
      502,
    );
  if (earliest > start || page.deletedRecords.length > MAX_DELETIONS)
    return recoverDeletionHistory(
      sync,
      lease,
      earliest > start
        ? "Deletion history expired"
        : "Deletion batch exceeds limit",
    );
  const waiting = minute(through) <= start;
  const nextCheckAt = new Date(Date.now() + SYNC_INTERVAL);
  const rows = page.deletedRecords.map(
    (record: { id: unknown; deletedDate: unknown }) => {
      const deletedAt = new Date(String(record.deletedDate ?? ""));
      if (
        typeof record.id !== "string" ||
        !sfId(record.id) ||
        Number.isNaN(deletedAt.getTime()) ||
        deletedAt < start ||
        deletedAt > through
      )
        throw new AppError(
          "Salesforce returned an invalid deleted Contact.",
          502,
        );
      return { id: record.id as string, deletedAt };
    },
  );
  const deletedEmails: string[] = [];
  await db.$transaction(async (tx) => {
    const done = through >= minute(sync.scanUntil!);
    const owner = await tx.contactMirrorSync.updateMany({
      where: {
        id: SYNC_ID,
        enabled: true,
        orgId: sync.orgId,
        leaseUntil: lease,
      },
      data: waiting
        ? {
            phase: "waiting_deletions",
            dueAt: nextCheckAt,
            error: null,
            leaseUntil: null,
          }
        : done
          ? {
              phase: "idle",
              error: null,
              deletedThrough: through,
              scanUntil: null,
              lastCompletedAt: new Date(),
              dueAt:
                Date.now() - through.getTime() > SYNC_INTERVAL
                  ? new Date()
                  : new Date(Date.now() + SYNC_INTERVAL),
              leaseUntil: null,
            }
          : {
              phase: "deletions",
              deletedThrough: through,
              leaseUntil: null,
              error: null,
            },
    });
    if (!owner.count || lease.getTime() <= Date.now())
      throw new AppError(
        "The Contact mirror lease expired. Retry this deletion window.",
        409,
      );
    for (let offset = 0; offset < rows.length; offset += 200) {
      const batch = rows.slice(offset, offset + 200);
      const priorEmails = await tx.$queryRaw<{ email: string }[]>(Prisma.sql`
        SELECT DISTINCT p.email FROM "forcemultiplier"."Person" p
        WHERE p."orgId"=${sync.orgId}
          AND p."salesforceId" IN (${Prisma.join(batch.map((r: { id: string }) => r.id))})
          AND p.email IS NOT NULL
      `);
      deletedEmails.push(...priorEmails.map((row) => row.email));
      const values = Prisma.join(
        batch.map(
          (r: { id: string; deletedAt: Date }) =>
            Prisma.sql`(${r.id}, ${r.deletedAt})`,
        ),
      );
      await tx.$executeRaw(Prisma.sql`
        UPDATE "forcemultiplier"."Person" p SET unavailable = true, email = NULL, "optedOut" = false FROM (VALUES ${values}) AS d(id, "deletedAt")
        WHERE p."orgId"=${sync.orgId} AND p."salesforceId"=d.id
      `);
      await tx.$executeRaw(Prisma.sql`
        UPDATE "forcemultiplier"."ContactMirror" AS c SET
          email = NULL, "normalizedEmail" = NULL, "firstName" = NULL,
          "lastName" = NULL, "extraFields" = '{}'::jsonb, "optedOut" = true,
          "systemModstamp" = d."deletedAt", "deletedAt" = d."deletedAt",
          "observedAt" = NOW()
        FROM (VALUES ${values}) AS d(id, "deletedAt")
        WHERE c."orgId" = ${sync.orgId} AND c."salesforceId" = d.id
          AND c."systemModstamp" <= d."deletedAt"
      `);
    }
  });
  if (deletedEmails.length)
    await reconcileSalesforceOptIns(deletedEmails, sync.orgId!).catch((error) =>
      console.warn("Contact mirror deletion opt-in reconciliation failed", {
        error: publicError(error).error,
      }),
    );
  if (waiting) {
    if (sync.phase !== "waiting_deletions")
      console.info("Contact mirror waiting for Salesforce deletion coverage", {
        start,
        through,
        nextCheckAt,
      });
    return { waiting: true };
  }
  return {
    phase: "deletions",
    deleted: rows.length,
    done: through >= minute(sync.scanUntil!),
  };
}

function fieldQuery(
  job: FieldBackfill,
  exclusions: QueryGroup,
  after?: string | null,
) {
  if (after && !sfId(after))
    throw new AppError("Invalid field scan checkpoint.", 409);
  const excluded = buildContactCondition(exclusions);
  const conditions = [
    excluded && `NOT (${excluded})`,
    after && `Id > '${after}'`,
  ].filter(Boolean);
  return `SELECT Id, ${Object.keys(job.types).join(", ")} FROM Contact${conditions.length ? " WHERE " + conditions.join(" AND ") : ""} ORDER BY Id`;
}

async function mergeFieldValues(
  tx: Prisma.TransactionClient,
  orgId: string,
  rows: { id: string; values: Record<string, unknown> }[],
) {
  if (!rows.length) return 0;
  const [result] = await tx.$queryRaw<
    { matched: number; oversized: boolean | null }[]
  >`
    WITH updated AS (
      UPDATE "forcemultiplier"."ContactMirror" c SET "extraFields" = c."extraFields" || r.patch
      FROM jsonb_to_recordset(${JSON.stringify(rows.map((row) => ({ id: row.id, patch: row.values })))}::jsonb) AS r(id text, patch jsonb)
      WHERE c."orgId"=${orgId} AND c."salesforceId"=r.id AND c."deletedAt" IS NULL
      RETURNING c."extraFields"
    )
    SELECT count(*)::int AS matched, bool_or(length("extraFields"::text)>16384) AS oversized FROM updated
  `;
  if (result.oversized)
    throw new AppError(
      "The selected fields exceed the mirror size limit for a Contact.",
    );
  return result.matched;
}

export async function importMirrorFields(
  jobId: string,
  rows?: string[][],
  acceptMissing?: number,
) {
  const account = await connection("salesforce");
  if (!account.tokens || !account.externalId)
    throw new AppError("Connect Salesforce first.", 409);
  const orgId = account.externalId;
  return db.$transaction(
    async (tx) => {
      const sync = await tx.contactMirrorSync.findUniqueOrThrow({
        where: { id: SYNC_ID },
      });
      const job = sync.backfill as FieldBackfill | null;
      if (
        sync.enabled ||
        sync.phase !== "backfill" ||
        sync.orgId !== orgId ||
        job?.id !== jobId
      )
        throw new AppError(
          "Pause the field import and refresh its settings.",
          409,
        );
      const owner = await tx.contactMirrorSync.updateMany({
        where: {
          id: SYNC_ID,
          enabled: false,
          phase: "backfill",
          orgId,
          backfill: { equals: sync.backfill! },
        },
        data: { error: null },
      });
      if (!owner.count)
        throw new AppError("Field settings changed. Refresh and retry.", 409);
      const fields = Object.keys(job.types);
      if (rows) {
        const batch = rows.map((cells) => {
          try {
            if (cells.length !== fields.length + 1)
              throw new Error("Unexpected CSV column count.");
            return {
              id: contactId(cells[0]),
              values: Object.fromEntries(
                fields.map((f, i) => [
                  f,
                  csvFieldValue(cells[i + 1], job.types[f]),
                ]),
              ),
            };
          } catch (e) {
            throw new AppError((e as Error).message);
          }
        });
        if (new Set(batch.map((r) => r.id)).size !== batch.length)
          throw new AppError("Duplicate Contact Id in batch.");
        return { matched: await mergeFieldValues(tx, orgId, batch) };
      }
      const [result] = await tx.$queryRaw<{ missing: number }[]>`
      SELECT count(*)::int AS missing FROM "forcemultiplier"."ContactMirror"
      WHERE "orgId"=${orgId} AND "deletedAt" IS NULL AND NOT ("extraFields" ?& ARRAY[${Prisma.join(fields)}]::text[])
    `;
      if (!result.missing || acceptMissing === result.missing)
        await tx.contactMirrorSync.update({
          where: { id: SYNC_ID },
          data: {
            phase: sync.scanUntil ? "deletions" : "idle",
            backfill: Prisma.DbNull,
            queryCursor: null,
            processed: 0,
            total: 0,
            dueAt: new Date(),
          },
        });
      return { missing: result.missing };
    },
    { timeout: 60000 },
  );
}

async function backfillPage(sync: ContactMirrorSync, lease: Date) {
  const job = sync.backfill as FieldBackfill;
  const fields = Object.keys(job.types);
  const query =
    fieldQuery(job, selectedExclusions(sync.exclusions), sync.queryCursor) +
    " LIMIT 2000";
  const page = await providerRequest(
    "salesforce",
    `/services/data/${SF_VERSION}/query?q=${encodeURIComponent(query)}`,
    { headers: { "Sforce-Query-Options": "batchSize=2000" } },
    { externalId: sync.orgId! },
  );
  if (
    !Array.isArray(page?.records) ||
    typeof page.done !== "boolean" ||
    (!page.done && !page.records.length)
  )
    throw new AppError("Incomplete Salesforce field page.", 502);
  const rows = page.records.map((record: Record<string, unknown>) => {
    if (
      typeof record.Id !== "string" ||
      !sfId(record.Id) ||
      !record.Id.startsWith("003")
    )
      throw new AppError("Invalid Salesforce Contact Id.", 502);
    const values = Object.fromEntries(
      fields.map((f) => {
        const value = record[f];
        if (
          value !== null &&
          typeof value !== "boolean" &&
          !(typeof value === "number" && Number.isFinite(value)) &&
          !(typeof value === "string" && value.length <= 4096)
        )
          throw new AppError("Invalid Salesforce field value.", 502);
        return [f, value];
      }),
    );
    return { id: record.Id, values };
  });
  const done = page.done && rows.length < 2000;
  const last = rows.at(-1)?.id;
  if (!done && last === sync.queryCursor)
    throw new AppError("The field scan did not advance.", 502);
  await db.$transaction(
    async (tx) => {
      const owner = await tx.contactMirrorSync.updateMany({
        where: {
          id: SYNC_ID,
          enabled: true,
          phase: "backfill",
          leaseUntil: lease,
        },
        data: {
          phase: done ? (sync.scanUntil ? "deletions" : "idle") : "backfill",
          backfill: done ? Prisma.DbNull : job,
          queryCursor: done ? null : last,
          processed: done ? 0 : sync.processed + rows.length,
          total: done ? 0 : sync.total,
          leaseUntil: null,
          error: null,
          dueAt: new Date(),
        },
      });
      if (!owner.count)
        throw new AppError("Field import paused. Retry this page.", 409);
      await mergeFieldValues(tx, sync.orgId!, rows);
    },
    { timeout: 60000 },
  );
  return { phase: "backfill", processed: sync.processed + rows.length, done };
}

export async function runContactMirrorStep() {
  const lease = new Date(Date.now() + LEASE);
  const claim = await db.contactMirrorSync.updateMany({
    where: {
      id: SYNC_ID,
      enabled: true,
      AND: [
        {
          OR: [
            { dueAt: { lte: new Date() } },
            { phase: { notIn: ["idle", "waiting_deletions"] } },
            {
              phase: "idle",
              dueAt: { gt: new Date(Date.now() + SYNC_INTERVAL) },
            },
          ],
        },
      ],
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
    },
    data: { leaseUntil: lease },
  });
  if (!claim.count) return { idle: true };
  try {
    let sync = await db.contactMirrorSync.findUniqueOrThrow({
      where: { id: SYNC_ID },
    });
    const account = await connection("salesforce");
    if (
      !account.tokens ||
      !account.externalId ||
      account.externalId !== sync.orgId
    ) {
      await db.contactMirrorSync.updateMany({
        where: { id: SYNC_ID, leaseUntil: lease },
        data: {
          enabled: false,
          leaseUntil: null,
          error:
            "The Salesforce connection changed. Review and re-enable the Contact mirror.",
        },
      });
      return { paused: true };
    }
    const previous = sync.formulaDefinitions;
    if (
      previous == null ||
      (typeof previous === "object" && Object.keys(previous).length > 0)
    ) {
      const metadata = await describe("Contact", sync.orgId!);
      let definitions: Record<string, string>;
      try {
        definitions = formulaSnapshot(
          selectedFields(sync.fields),
          selectedExclusions(sync.exclusions),
          metadata,
        );
      } catch (error) {
        await db.contactMirrorSync.updateMany({
          where: { id: SYNC_ID, leaseUntil: lease },
          data: {
            enabled: false,
            leaseUntil: null,
            error: `The Contact mirror paused: ${publicError(error).error}`,
          },
        });
        return { paused: true };
      }
      if (!sameFormulaDefinitions(previous, definitions)) {
        const restart =
          sync.phase !== "bootstrap" ||
          sync.processed > 0 ||
          Boolean(sync.scanId || sync.queryCursor || sync.scanUntil);
        sync = await db.contactMirrorSync.update({
          where: {
            id: SYNC_ID,
            enabled: true,
            orgId: sync.orgId,
            leaseUntil: lease,
          },
          data: {
            formulaDefinitions: definitions,
            ...(restart
              ? {
                  phase: "bootstrap",
                  backfill: Prisma.DbNull,
                  cursor: null,
                  deletedThrough: null,
                  scanUntil: null,
                  queryCursor: null,
                  scanId: null,
                  processed: 0,
                  total: 0,
                  lastFullCount: null,
                  lastCompletedAt: null,
                }
              : {}),
          },
        });
      }
    }
    if (sync.phase === "backfill") return await backfillPage(sync, lease);
    if (
      sync.phase === "idle" ||
      (sync.phase === "waiting_deletions" &&
        sync.cursor &&
        Date.now() - sync.cursor.getTime() >= DAY)
    ) {
      if (
        !sync.cursor ||
        !sync.deletedThrough ||
        Date.now() - sync.deletedThrough.getTime() > 14 * DAY
      )
        return await recoverDeletionHistory(
          sync,
          lease,
          "Missing or expired checkpoint",
        );
      const nextBoundary = minute(new Date(Date.now() - 2 * MINUTE));
      if (nextBoundary <= sync.cursor) {
        await db.contactMirrorSync.updateMany({
          where: { id: SYNC_ID, leaseUntil: lease },
          data: {
            leaseUntil: null,
            dueAt: new Date(sync.cursor.getTime() + 3 * MINUTE),
          },
        });
        return { idle: true };
      }
      sync = await db.contactMirrorSync.update({
        where: { id: SYNC_ID },
        data: {
          phase: "changes",
          scanUntil: nextBoundary,
          processed: 0,
          total: 0,
          dueAt: new Date(),
        },
      });
    }
    if (sync.phase === "bootstrap" || sync.phase === "changes") {
      const boundary =
        sync.scanUntil ?? minute(new Date(Date.now() - 2 * MINUTE));
      if (sync.phase === "changes" && sync.cursor && boundary <= sync.cursor) {
        await db.contactMirrorSync.updateMany({
          where: { id: SYNC_ID, leaseUntil: lease },
          data: {
            leaseUntil: null,
            dueAt: new Date(sync.cursor.getTime() + 3 * MINUTE),
          },
        });
        return { idle: true };
      }
      const result = await saveContactPage(sync, lease, boundary);
      return result;
    }
    if (sync.phase === "excluded") return await saveExcludedPage(sync, lease);
    if (sync.phase === "deletions" || sync.phase === "waiting_deletions")
      return await saveDeletedWindow(sync, lease);
    throw new AppError(
      "Unknown Contact mirror phase. The mirror is paused.",
      409,
    );
  } catch (error) {
    await db.contactMirrorSync.updateMany({
      where: { id: SYNC_ID, leaseUntil: lease },
      data: { leaseUntil: null, error: publicError(error).error },
    });
    throw error;
  }
}
