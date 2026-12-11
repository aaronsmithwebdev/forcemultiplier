import { Prisma, type PreferenceSalesforceMapping } from "@prisma/client";
import { db } from "./db";
import { normalizedEmail } from "./email";
import { AppError, publicError } from "./errors";
import { connection, providerRequest, SF_VERSION } from "./providers";
import {
  describe,
  type MetadataField,
  type ObjectMetadata,
} from "./salesforce";
import { quote, sfId } from "./soql";

const SYNC_ID = "salesforce";
const TO_FORCE_MULTIPLIER = "salesforce_to_forcemultiplier";
const TO_SALESFORCE = "forcemultiplier_to_salesforce";
const SF_IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*$/;
const SUPPORTED_TARGET_TYPES = new Set([
  "boolean",
  "picklist",
  "string",
  "textarea",
]);
const SUPPORTED_MATCH_TYPES = new Set(["picklist", "string"]);
const MAX_RETRY_ATTEMPTS = 8;

export type PreferenceMappingInput = {
  objectName: string;
  contactField?: string | null;
  matchField?: string | null;
  matchValue?: string | null;
  fieldName: string;
  optedInValue: string;
  optedOutValue: string;
};

export type ValidatedPreferenceMapping = {
  objectName: string;
  contactField: string | null;
  contactRelationship: string | null;
  matchField: string | null;
  matchValue: string | null;
  fieldName: string;
  fieldType: string;
  optedInValue: string;
  optedOutValue: string;
};

export type PreferenceSyncObjectOption = {
  name: string;
  label: string;
  custom: boolean;
  contactFields: { field: string; relationshipName: string | null }[];
};

async function salesforceAccount() {
  const account = await connection("salesforce");
  if (!account.tokens || !account.externalId)
    throw new AppError(
      "Connect Salesforce before configuring preference sync.",
      409,
    );
  return account;
}

function activePicklistValues(field: MetadataField) {
  return (field.picklistValues ?? [])
    .filter((entry) => entry.active)
    .map((entry) => ({ label: entry.label, value: entry.value }));
}

export async function preferenceSyncObjects(): Promise<{
  orgId: string;
  objects: PreferenceSyncObjectOption[];
}> {
  const account = await salesforceAccount();
  const [contactMeta, globalDescribe] = await Promise.all([
    describe("Contact", account.externalId!),
    providerRequest(
      "salesforce",
      `/services/data/${SF_VERSION}/sobjects`,
      {},
      { externalId: account.externalId! },
    ),
  ]);
  const sobjects = new Map<
    string,
    {
      name: string;
      label: string;
      custom?: boolean;
      queryable?: boolean;
      createable?: boolean;
      updateable?: boolean;
      deprecatedAndHidden?: boolean;
    }
  >();
  for (const item of Array.isArray(globalDescribe?.sobjects)
    ? globalDescribe.sobjects
    : [])
    if (typeof item?.name === "string") sobjects.set(item.name, item);

  const byChild = new Map<string, PreferenceSyncObjectOption>();
  for (const rel of contactMeta.childRelationships ?? []) {
    if (
      !rel?.childSObject ||
      rel.childSObject === "Contact" ||
      !SF_IDENTIFIER.test(rel.childSObject) ||
      !SF_IDENTIFIER.test(rel.field)
    )
      continue;
    const info = sobjects.get(rel.childSObject);
    if (
      !info ||
      info.deprecatedAndHidden ||
      !info.queryable ||
      !info.createable ||
      !info.updateable
    )
      continue;
    const existing = byChild.get(rel.childSObject) ?? {
      name: info.name,
      label: info.label || info.name,
      custom: Boolean(info.custom),
      contactFields: [],
    };
    if (!existing.contactFields.some((item) => item.field === rel.field))
      existing.contactFields.push({
        field: rel.field,
        relationshipName: rel.relationshipName ?? null,
      });
    byChild.set(rel.childSObject, existing);
  }

  const children = [...byChild.values()].sort((a, b) =>
    a.custom !== b.custom
      ? a.custom
        ? -1
        : 1
      : a.label.localeCompare(b.label) || a.name.localeCompare(b.name),
  );
  return {
    orgId: account.externalId!,
    objects: [
      {
        name: "Contact",
        label: contactMeta.label || "Contact",
        custom: false,
        contactFields: [],
      },
      ...children,
    ],
  };
}

export async function preferenceSyncObjectFields(objectName: string) {
  if (!SF_IDENTIFIER.test(objectName))
    throw new AppError("Invalid Salesforce object name.");
  const account = await salesforceAccount();
  const meta = await describe(objectName, account.externalId!);
  const isContact = meta.name === "Contact";
  if (
    meta.queryable === false ||
    meta.updateable === false ||
    (!isContact && meta.createable === false)
  )
    throw new AppError(
      `The connected Salesforce user cannot ${isContact ? "query and update" : "query, create, and update"} ${meta.name}.`,
      403,
    );

  const contactFields = isContact
    ? []
    : meta.fields
        .filter(
          (field) =>
            field.type === "reference" &&
            field.referenceTo?.includes("Contact") &&
            Boolean(field.relationshipName) &&
            field.createable !== false &&
            field.filterable !== false,
        )
        .map((field) => ({
          name: field.name,
          label: field.label,
          relationshipName: field.relationshipName!,
          nillable: field.nillable !== false,
        }))
        .sort((a, b) => a.label.localeCompare(b.label));

  if (!isContact && !contactFields.length)
    throw new AppError(
      `${meta.name} has no createable lookup or master-detail field pointing to Contact.`,
      422,
    );

  const sortFields = <T extends { name: string; label: string }>(items: T[]) =>
    items.sort((a, b) => {
      const aCustom = a.name.endsWith("__c");
      const bCustom = b.name.endsWith("__c");
      if (aCustom !== bCustom) return aCustom ? -1 : 1;
      return a.label.localeCompare(b.label) || a.name.localeCompare(b.name);
    });

  const targetFields = sortFields(
    meta.fields
      .filter(
        (field) =>
          SUPPORTED_TARGET_TYPES.has(field.type) &&
          field.updateable === true &&
          (isContact || field.createable === true) &&
          field.filterable !== false &&
          !(isContact && field.name === "HasOptedOutOfEmail"),
      )
      .map((field) => ({
        name: field.name,
        label: field.label,
        type: field.type,
        restrictedPicklist: Boolean(field.restrictedPicklist),
        picklistValues: activePicklistValues(field),
      })),
  );

  const matchFields = isContact
    ? []
    : sortFields(
        meta.fields
          .filter(
            (field) =>
              SUPPORTED_MATCH_TYPES.has(field.type) &&
              field.createable === true &&
              field.filterable !== false,
          )
          .map((field) => ({
            name: field.name,
            label: field.label,
            type: field.type,
            restrictedPicklist: Boolean(field.restrictedPicklist),
            picklistValues: activePicklistValues(field),
          })),
      );

  return {
    name: meta.name,
    label: meta.label,
    isContact,
    contactFields,
    targetFields,
    matchFields,
  };
}

export function validatePreferenceMapping(
  input: PreferenceMappingInput,
  meta: ObjectMetadata,
): ValidatedPreferenceMapping {
  const objectName = input.objectName.trim();
  if (!SF_IDENTIFIER.test(objectName) || objectName !== meta.name)
    throw new AppError("Choose a valid Salesforce object.");
  const isContact = objectName === "Contact";
  if (
    meta.queryable === false ||
    meta.updateable === false ||
    (!isContact && meta.createable === false)
  )
    throw new AppError(
      `The connected Salesforce user lacks permission to ${isContact ? "query and update" : "query, create, and update"} ${objectName}.`,
      403,
    );

  let contactField: string | null = null;
  let contactRelationship: string | null = null;
  let matchField: string | null = null;
  let matchValue: string | null = null;

  if (!isContact) {
    const requestedLink = input.contactField?.trim() || "";
    const link = meta.fields.find((field) => field.name === requestedLink);
    if (
      !link ||
      link.type !== "reference" ||
      !link.referenceTo?.includes("Contact") ||
      !link.relationshipName ||
      link.createable === false ||
      link.filterable === false
    )
      throw new AppError(
        `Choose a valid Contact lookup or master-detail field on ${objectName}.`,
      );
    contactField = link.name;
    contactRelationship = link.relationshipName;

    const requestedMatchField = input.matchField?.trim() || "";
    const requestedMatchValue = input.matchValue?.trim() || "";
    if (requestedMatchField) {
      const matcher = meta.fields.find(
        (field) => field.name === requestedMatchField,
      );
      if (
        !matcher ||
        !SUPPORTED_MATCH_TYPES.has(matcher.type) ||
        matcher.createable !== true ||
        matcher.filterable === false
      )
        throw new AppError(
          `Field ${objectName}.${requestedMatchField} cannot be used to match preference records.`,
        );
      if (!requestedMatchValue || requestedMatchValue.length > 255)
        throw new AppError(
          `Enter the ${matcher.label} value that identifies this preference category.`,
        );
      if (matcher.type === "picklist" && matcher.restrictedPicklist) {
        const valid = activePicklistValues(matcher).some(
          (entry) => entry.value === requestedMatchValue,
        );
        if (!valid)
          throw new AppError(
            `“${requestedMatchValue}” is not an active picklist value for ${objectName}.${matcher.name}.`,
          );
      }
      matchField = matcher.name;
      matchValue = requestedMatchValue;
    } else if (requestedMatchValue) {
      throw new AppError(
        "Choose a record matching field before entering a match value.",
      );
    }
  }

  const fieldName = input.fieldName.trim();
  if (isContact && fieldName === "HasOptedOutOfEmail")
    throw new AppError(
      "Contact.HasOptedOutOfEmail is managed by Suppressions, not email preference categories.",
    );
  const target = meta.fields.find((field) => field.name === fieldName);
  if (
    !target ||
    !SUPPORTED_TARGET_TYPES.has(target.type) ||
    target.updateable !== true ||
    (!isContact && target.createable !== true) ||
    target.filterable === false
  )
    throw new AppError(
      `The connected Salesforce user cannot update ${objectName}.${fieldName} as a preference field.`,
      403,
    );
  if (fieldName === contactField || fieldName === matchField)
    throw new AppError(
      "Choose a different field for the preference value than the Contact link or match field.",
    );

  let optedInValue = input.optedInValue.trim();
  let optedOutValue = input.optedOutValue.trim();
  if (!optedInValue || !optedOutValue)
    throw new AppError("Enter both opted-in and opted-out values.");
  if (optedInValue.length > 255 || optedOutValue.length > 255)
    throw new AppError(
      "Mapped preference values can be at most 255 characters.",
    );

  if (target.type === "boolean") {
    optedInValue = optedInValue.toLowerCase();
    optedOutValue = optedOutValue.toLowerCase();
    if (
      !["true", "false"].includes(optedInValue) ||
      !["true", "false"].includes(optedOutValue) ||
      optedInValue === optedOutValue
    )
      throw new AppError(
        "Checkbox fields must map opted-in and opted-out to opposite true/false values.",
      );
  } else {
    if (optedInValue === optedOutValue)
      throw new AppError(
        "Opted-in and opted-out values must be different for two-way sync.",
      );
    if (target.type === "picklist" && target.restrictedPicklist) {
      const allowed = new Set(
        activePicklistValues(target).map((entry) => entry.value),
      );
      if (!allowed.has(optedInValue) || !allowed.has(optedOutValue))
        throw new AppError(
          `Mapped values must match active picklist options on ${objectName}.${target.name}.`,
        );
    }
  }

  return {
    objectName,
    contactField,
    contactRelationship,
    matchField,
    matchValue,
    fieldName: target.name,
    fieldType: target.type,
    optedInValue,
    optedOutValue,
  };
}

export function serializePreferenceValue(
  mapping: Pick<
    PreferenceSalesforceMapping,
    "fieldType" | "optedInValue" | "optedOutValue"
  >,
  optedIn: boolean,
): boolean | string {
  const value = optedIn ? mapping.optedInValue : mapping.optedOutValue;
  return mapping.fieldType === "boolean" ? value === "true" : value;
}

export function interpretSalesforceValue(
  mapping: Pick<
    PreferenceSalesforceMapping,
    "fieldType" | "optedInValue" | "optedOutValue"
  >,
  rawValue: unknown,
): boolean | null {
  if (mapping.fieldType === "boolean") {
    if (typeof rawValue !== "boolean") return null;
    const text = rawValue ? "true" : "false";
    if (text === mapping.optedInValue) return true;
    if (text === mapping.optedOutValue) return false;
    return null;
  }
  if (rawValue === null || rawValue === undefined) return null;
  const text = String(rawValue);
  if (text === mapping.optedInValue) return true;
  if (text === mapping.optedOutValue) return false;
  return null;
}

export function salesforcePreferenceQuery(
  mapping: Pick<
    PreferenceSalesforceMapping,
    | "objectName"
    | "contactField"
    | "contactRelationship"
    | "matchField"
    | "matchValue"
    | "fieldName"
    | "fieldType"
    | "optedInValue"
    | "optedOutValue"
  >,
  cursor: Date | null,
  boundary: Date,
) {
  const isContact = mapping.objectName === "Contact";
  const fields = isContact
    ? ["Id", "Email", mapping.fieldName, "SystemModstamp"]
    : [
        "Id",
        mapping.contactField!,
        `${mapping.contactRelationship!}.Email`,
        mapping.fieldName,
        "SystemModstamp",
      ];
  const where: string[] = [];
  if (!isContact) where.push(`${mapping.contactField!} != null`);
  if (!isContact && mapping.matchField && mapping.matchValue != null)
    where.push(`${mapping.matchField} = ${quote(mapping.matchValue)}`);
  if (mapping.fieldType === "boolean") {
    // On Contact checkboxes, false is Salesforce's default for untouched records;
    // initial baseline only pulls checked records, while incremental scans catch unchecks too.
    if (isContact && !cursor) where.push(`${mapping.fieldName} = true`);
  } else {
    where.push(
      `${mapping.fieldName} IN (${quote(mapping.optedInValue)}, ${quote(mapping.optedOutValue)})`,
    );
  }
  where.push(`SystemModstamp <= ${boundary.toISOString()}`);
  if (cursor) where.push(`SystemModstamp > ${cursor.toISOString()}`);
  return `SELECT ${fields.join(", ")} FROM ${mapping.objectName} WHERE ${where.join(" AND ")} ORDER BY SystemModstamp, Id`;
}

export async function savePreferenceMapping(
  categoryId: string,
  input: PreferenceMappingInput,
) {
  const category = await db.preferenceCategory.findUnique({
    where: { id: categoryId },
    select: { id: true },
  });
  if (!category) throw new AppError("Category not found.", 404);
  const account = await salesforceAccount();
  const orgId = account.externalId!;
  const meta = await describe(input.objectName.trim(), orgId);
  const validated = validatePreferenceMapping(input, meta);

  const conflict = await db.preferenceSalesforceMapping.findFirst({
    where: {
      orgId,
      categoryId: { not: categoryId },
      objectName: validated.objectName,
      contactField: validated.contactField,
      matchField: validated.matchField,
      matchValue: validated.matchValue,
      fieldName: validated.fieldName,
    },
    include: { category: { select: { title: true } } },
  });
  if (conflict)
    throw new AppError(
      `This Salesforce target is already mapped to “${conflict.category.title}”.`,
      409,
    );

  const existing = await db.preferenceSalesforceMapping.findUnique({
    where: { categoryId },
  });
  const unchanged =
    existing &&
    existing.orgId === orgId &&
    existing.objectName === validated.objectName &&
    existing.contactField === validated.contactField &&
    existing.contactRelationship === validated.contactRelationship &&
    existing.matchField === validated.matchField &&
    existing.matchValue === validated.matchValue &&
    existing.fieldName === validated.fieldName &&
    existing.fieldType === validated.fieldType &&
    existing.optedInValue === validated.optedInValue &&
    existing.optedOutValue === validated.optedOutValue;

  if (unchanged) return existing;

  const saved = await db.$transaction(async (tx) => {
    const mapping = existing
      ? await tx.preferenceSalesforceMapping.update({
          where: { categoryId },
          data: {
            orgId,
            ...validated,
            version: { increment: 1 },
            cursor: null,
            scanCursor: null,
            scanUntil: null,
            lastScannedAt: null,
          },
        })
      : await tx.preferenceSalesforceMapping.create({
          data: {
            categoryId,
            orgId,
            ...validated,
          },
        });
    if (existing) {
      await tx.preferenceSyncEvent.updateMany({
        where: {
          mappingId: existing.id,
          direction: TO_SALESFORCE,
          status: {
            in: ["queued", "pending", "failed", "unmatched", "ambiguous"],
          },
        },
        data: { status: "superseded", processedAt: new Date() },
      });
    }
    return mapping;
  });
  return saved;
}

export async function deletePreferenceMapping(categoryId: string) {
  const existing = await db.preferenceSalesforceMapping.findUnique({
    where: { categoryId },
  });
  if (!existing) return { ok: true };
  await db.$transaction([
    db.preferenceSyncEvent.updateMany({
      where: {
        mappingId: existing.id,
        direction: TO_SALESFORCE,
        status: {
          in: ["queued", "pending", "failed", "unmatched", "ambiguous"],
        },
      },
      data: { status: "superseded", processedAt: new Date() },
    }),
    db.preferenceSalesforceMapping.delete({ where: { categoryId } }),
  ]);
  return { ok: true };
}

export async function preferenceSyncState() {
  const [account, sync, mappings, recentEvents, grouped] = await Promise.all([
    db.connection.findUnique({ where: { provider: "salesforce" } }),
    db.salesforcePreferenceSync.findUnique({ where: { id: SYNC_ID } }),
    db.preferenceSalesforceMapping.findMany({
      orderBy: { createdAt: "asc" },
    }),
    db.preferenceSyncEvent.findMany({
      orderBy: { recordedAt: "desc" },
      take: 40,
      select: {
        id: true,
        categoryId: true,
        email: true,
        optedIn: true,
        direction: true,
        source: true,
        sourceUpdatedAt: true,
        salesforceContactId: true,
        salesforceRecordId: true,
        status: true,
        attempts: true,
        error: true,
        recordedAt: true,
        processedAt: true,
      },
    }),
    db.preferenceSyncEvent.groupBy({
      by: ["direction", "status"],
      _count: { _all: true },
    }),
  ]);
  const connected = Boolean(account?.tokens && account?.externalId);
  const orgId = account?.externalId ?? null;
  const activeMappings = orgId
    ? mappings.filter((mapping) => mapping.orgId === orgId)
    : [];
  return {
    connected,
    orgId,
    orgLabel: account?.label ?? null,
    schedulerReady: Boolean(process.env.CRON_SECRET),
    sync: {
      enabled: sync?.enabled ?? false,
      orgId: sync?.orgId ?? null,
      scanning: activeMappings.some((mapping) => Boolean(mapping.scanCursor)),
      lastRunAt: sync?.lastRunAt ?? null,
      lastCompletedAt: sync?.lastCompletedAt ?? null,
      error: sync?.error ?? null,
      counts: Object.fromEntries(
        grouped.map((row) => [
          `${row.direction}:${row.status}`,
          row._count._all,
        ]),
      ),
    },
    mappings: activeMappings.map((mapping) => ({
      id: mapping.id,
      categoryId: mapping.categoryId,
      objectName: mapping.objectName,
      contactField: mapping.contactField,
      contactRelationship: mapping.contactRelationship,
      matchField: mapping.matchField,
      matchValue: mapping.matchValue,
      fieldName: mapping.fieldName,
      fieldType: mapping.fieldType,
      optedInValue: mapping.optedInValue,
      optedOutValue: mapping.optedOutValue,
      version: mapping.version,
      lastScannedAt: mapping.lastScannedAt,
      scanning: Boolean(mapping.scanCursor),
    })),
    recentEvents,
  };
}

export async function setSalesforcePreferenceSync(enabled: boolean) {
  if (!enabled) {
    await db.salesforcePreferenceSync.upsert({
      where: { id: SYNC_ID },
      create: { id: SYNC_ID },
      update: { enabled: false },
    });
    return preferenceSyncState();
  }
  const account = await salesforceAccount();
  const orgId = account.externalId!;
  const mappings = await db.preferenceSalesforceMapping.findMany({
    where: { orgId },
  });
  if (!mappings.length)
    throw new AppError(
      "Map at least one preference category to Salesforce before enabling sync.",
      409,
    );
  const cache = new Map<string, ObjectMetadata>();
  for (const mapping of mappings) {
    if (!cache.has(mapping.objectName))
      cache.set(mapping.objectName, await describe(mapping.objectName, orgId));
    validatePreferenceMapping(mapping, cache.get(mapping.objectName)!);
  }
  const current = await db.salesforcePreferenceSync.findUnique({
    where: { id: SYNC_ID },
  });
  const sameOrg = current?.orgId === orgId;
  await db.salesforcePreferenceSync.upsert({
    where: { id: SYNC_ID },
    create: { id: SYNC_ID, enabled: true, orgId },
    update: {
      enabled: true,
      orgId,
      ...(sameOrg ? {} : { lastCompletedAt: null }),
      error: null,
    },
  });
  return preferenceSyncState();
}

export async function retrySalesforcePreferenceEvents() {
  const sync = await db.salesforcePreferenceSync.findUnique({
    where: { id: SYNC_ID },
  });
  if (!sync?.enabled || !sync.orgId)
    throw new AppError("Enable Salesforce preference sync first.", 409);
  const result = await db.preferenceSyncEvent.updateMany({
    where: {
      orgId: sync.orgId,
      direction: TO_SALESFORCE,
      status: { in: ["failed", "unmatched", "ambiguous"] },
    },
    data: {
      status: "queued",
      salesforceContactId: null,
      salesforceRecordId: null,
      attempts: 0,
      availableAt: new Date(),
      error: null,
      processedAt: null,
    },
  });
  return { retried: result.count };
}

type InboundRecord = {
  recordId: string;
  contactId: string;
  email: string | null;
  rawValue: unknown;
  optedIn: boolean;
  occurredAt: Date;
};

export function parseInboundRecords(
  mapping: Pick<
    PreferenceSalesforceMapping,
    | "objectName"
    | "contactField"
    | "contactRelationship"
    | "fieldName"
    | "fieldType"
    | "optedInValue"
    | "optedOutValue"
  >,
  records: Record<string, any>[],
): InboundRecord[] {
  const isContact = mapping.objectName === "Contact";
  const output: InboundRecord[] = [];
  for (const record of records) {
    const occurredAt = new Date(record?.SystemModstamp || "");
    const recordId = record?.Id;
    const contactId = isContact ? recordId : record?.[mapping.contactField!];
    if (
      typeof recordId !== "string" ||
      !sfId(recordId) ||
      typeof contactId !== "string" ||
      !sfId(contactId) ||
      Number.isNaN(occurredAt.getTime())
    )
      throw new AppError(
        `Salesforce returned an invalid ${mapping.objectName} preference record.`,
        502,
      );
    const rawValue = record[mapping.fieldName];
    const optedIn = interpretSalesforceValue(mapping, rawValue);
    if (optedIn === null) continue;
    const rawEmail = isContact
      ? record.Email
      : record[mapping.contactRelationship!]?.Email;
    output.push({
      recordId,
      contactId,
      email: normalizedEmail(rawEmail),
      rawValue,
      optedIn,
      occurredAt,
    });
  }
  return output;
}

async function scanMappingInbound(
  mapping: PreferenceSalesforceMapping,
  guard: () => Promise<void>,
) {
  const boundary = mapping.scanUntil ?? new Date();
  const path =
    mapping.scanCursor ||
    `/services/data/${SF_VERSION}/query?q=${encodeURIComponent(
      salesforcePreferenceQuery(mapping, mapping.cursor, boundary),
    )}`;
  let page: any;
  try {
    page = await providerRequest(
      "salesforce",
      path,
      {},
      { externalId: mapping.orgId, timeoutMs: 25000 },
    );
  } catch (error) {
    if (
      mapping.scanCursor &&
      error instanceof AppError &&
      error.message.includes("INVALID_QUERY_LOCATOR")
    ) {
      await db.preferenceSalesforceMapping.update({
        where: { id: mapping.id },
        data: { scanCursor: null },
      });
      page = await providerRequest(
        "salesforce",
        `/services/data/${SF_VERSION}/query?q=${encodeURIComponent(
          salesforcePreferenceQuery(mapping, mapping.cursor, boundary),
        )}`,
        {},
        { externalId: mapping.orgId, timeoutMs: 25000 },
      );
    } else {
      throw error;
    }
  }
  if (
    !Array.isArray(page?.records) ||
    typeof page.done !== "boolean" ||
    (!page.done &&
      (typeof page.nextRecordsUrl !== "string" || page.nextRecordsUrl === path))
  )
    throw new AppError(
      `Salesforce returned an incomplete ${mapping.objectName} preference page.`,
      502,
    );

  const parsed = parseInboundRecords(mapping, page.records);
  const emails = [
    ...new Set(parsed.map((item) => item.email).filter(Boolean) as string[]),
  ];
  const existingRows = emails.length
    ? await db.categoryPreference.findMany({
        where: { categoryId: mapping.categoryId, email: { in: emails } },
      })
    : [];
  const stateByEmail = new Map<
    string,
    { optedIn: boolean; updatedAt: Date; changed: boolean }
  >(
    existingRows.map((row) => [
      row.email,
      { optedIn: row.optedIn, updatedAt: row.updatedAt, changed: false },
    ]),
  );

  const recordedAt = new Date();
  const syncEvents: Prisma.PreferenceSyncEventCreateManyInput[] = [];
  const preferenceEvents: Prisma.PreferenceEventCreateManyInput[] = [];
  // Checkbox columns on Contact or a 1:1 shared child object default to false;
  // only treat false as an opt-out when a local choice already exists.
  const isSharedCheckboxRow =
    mapping.fieldType === "boolean" && !mapping.matchField;

  for (const item of parsed) {
    if (!item.email) {
      syncEvents.push({
        dedupeKey: `sf_pref_in:${mapping.orgId}:${mapping.id}:${mapping.version}:${item.recordId}:no-email:${item.occurredAt.toISOString()}`,
        orgId: mapping.orgId,
        mappingId: mapping.id,
        mappingVersion: mapping.version,
        categoryId: mapping.categoryId,
        email: null,
        optedIn: item.optedIn,
        direction: TO_FORCE_MULTIPLIER,
        source: "salesforce",
        sourceUpdatedAt: item.occurredAt,
        salesforceContactId: item.contactId,
        salesforceRecordId: item.recordId,
        status: "invalid_email",
        error: "The Salesforce Contact has no valid email address.",
        recordedAt,
        processedAt: recordedAt,
      });
      continue;
    }

    const current = stateByEmail.get(item.email);
    if (isSharedCheckboxRow && item.rawValue === false && !current) continue;
    if (current) {
      if (current.optedIn === item.optedIn) continue;
      if (item.occurredAt <= current.updatedAt) continue;
    }

    stateByEmail.set(item.email, {
      optedIn: item.optedIn,
      updatedAt: item.occurredAt,
      changed: true,
    });
    preferenceEvents.push({
      email: item.email,
      categoryId: mapping.categoryId,
      optedIn: item.optedIn,
      source: "salesforce",
    });
    syncEvents.push({
      dedupeKey: `sf_pref_in:${mapping.orgId}:${mapping.id}:${mapping.version}:${item.recordId}:${item.email}:${item.optedIn ? "in" : "out"}:${item.occurredAt.toISOString()}`,
      orgId: mapping.orgId,
      mappingId: mapping.id,
      mappingVersion: mapping.version,
      categoryId: mapping.categoryId,
      email: item.email,
      optedIn: item.optedIn,
      direction: TO_FORCE_MULTIPLIER,
      source: "salesforce",
      sourceUpdatedAt: item.occurredAt,
      salesforceContactId: item.contactId,
      salesforceRecordId: item.recordId,
      status: "recorded",
      recordedAt,
      processedAt: recordedAt,
    });
  }

  const changedPreferences = [...stateByEmail.entries()].filter(
    ([, value]) => value.changed,
  );

  await guard();
  await db.$transaction(async (tx) => {
    for (const [email, next] of changedPreferences) {
      await tx.categoryPreference.upsert({
        where: {
          email_categoryId: { email, categoryId: mapping.categoryId },
        },
        create: {
          email,
          categoryId: mapping.categoryId,
          optedIn: next.optedIn,
          source: "salesforce",
          updatedAt: next.updatedAt,
        },
        update: {
          optedIn: next.optedIn,
          source: "salesforce",
          updatedAt: next.updatedAt,
        },
      });
    }
    if (changedPreferences.length) {
      await tx.preferenceSyncEvent.updateMany({
        where: {
          orgId: mapping.orgId,
          mappingId: mapping.id,
          categoryId: mapping.categoryId,
          direction: TO_SALESFORCE,
          email: { in: changedPreferences.map(([email]) => email) },
          status: {
            in: ["queued", "pending", "failed", "unmatched", "ambiguous"],
          },
        },
        data: { status: "superseded", processedAt: recordedAt },
      });
    }
    if (preferenceEvents.length)
      await tx.preferenceEvent.createMany({ data: preferenceEvents });
    if (syncEvents.length)
      await tx.preferenceSyncEvent.createMany({
        data: syncEvents,
        skipDuplicates: true,
      });
    await tx.preferenceSalesforceMapping.update({
      where: { id: mapping.id },
      data: page.done
        ? {
            cursor: boundary,
            scanCursor: null,
            scanUntil: null,
            lastScannedAt: recordedAt,
          }
        : { scanCursor: page.nextRecordsUrl, scanUntil: boundary },
    });
  });

  return { done: page.done };
}

type OutboundCandidate = {
  email: string;
  optedIn: boolean;
  source: string;
  updatedAt: Date;
};

async function queueOutboundForMapping(mapping: PreferenceSalesforceMapping) {
  const rows = await db.$queryRaw<OutboundCandidate[]>(Prisma.sql`
    SELECT c.email, c."optedIn", c.source, c."updatedAt"
    FROM "forcemultiplier"."CategoryPreference" c
    WHERE c."categoryId" = ${mapping.categoryId}
      AND NOT EXISTS (
        SELECT 1 FROM "forcemultiplier"."PreferenceSyncEvent" e
        WHERE e."orgId" = ${mapping.orgId}
          AND e."mappingId" = ${mapping.id}
          AND e."mappingVersion" = ${mapping.version}
          AND e."categoryId" = c."categoryId"
          AND e.email = c.email
          AND e."sourceUpdatedAt" >= c."updatedAt"
          AND e.status <> 'superseded'
      )
    ORDER BY c."updatedAt" ASC, c.email ASC
    LIMIT 100
  `);
  if (!rows.length) return;
  const now = new Date();
  await db.$transaction([
    db.preferenceSyncEvent.updateMany({
      where: {
        orgId: mapping.orgId,
        mappingId: mapping.id,
        categoryId: mapping.categoryId,
        direction: TO_SALESFORCE,
        email: { in: rows.map((row) => row.email) },
        status: {
          in: ["queued", "pending", "failed", "unmatched", "ambiguous"],
        },
      },
      data: { status: "superseded", processedAt: now },
    }),
    db.preferenceSyncEvent.createMany({
      data: rows.map((row) => ({
        dedupeKey: `sf_pref_out:${mapping.orgId}:${mapping.id}:${mapping.version}:${row.email}:${row.updatedAt.toISOString()}`,
        orgId: mapping.orgId,
        mappingId: mapping.id,
        mappingVersion: mapping.version,
        categoryId: mapping.categoryId,
        email: row.email,
        optedIn: row.optedIn,
        direction: TO_SALESFORCE,
        source: row.source,
        sourceUpdatedAt: row.updatedAt,
        status: "queued",
      })),
      skipDuplicates: true,
    }),
  ]);
}

async function queryAllPages(
  query: string,
  orgId: string,
): Promise<Record<string, any>[]> {
  const records: Record<string, any>[] = [];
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
      throw new AppError("Salesforce returned an incomplete query page.", 502);
    records.push(...page.records);
    cursor = page.done ? undefined : page.nextRecordsUrl;
    if (!page.done && !cursor)
      throw new AppError("Salesforce pagination did not advance.", 502);
  } while (cursor);
  return records;
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size)
    chunks.push(items.slice(i, i + size));
  return chunks;
}

async function queryContactsForEmails(
  emails: string[],
  mapping: PreferenceSalesforceMapping,
) {
  const unique = [...new Set(emails)];
  const selectFields =
    mapping.objectName === "Contact"
      ? `Id, Email, ${mapping.fieldName}`
      : "Id, Email";
  const all: Record<string, any>[] = [];
  for (const batch of chunk(unique, 50)) {
    const query = `SELECT ${selectFields} FROM Contact WHERE Email IN (${batch.map(quote).join(",")})`;
    all.push(...(await queryAllPages(query, mapping.orgId)));
  }
  const byEmail = new Map<string, Record<string, any>[]>();
  for (const record of all) {
    const email = normalizedEmail(record.Email);
    if (email) byEmail.set(email, [...(byEmail.get(email) ?? []), record]);
  }
  return byEmail;
}

async function queryChildRecordsForContacts(
  contactIds: string[],
  mapping: PreferenceSalesforceMapping,
) {
  const unique = [...new Set(contactIds)];
  const all: Record<string, any>[] = [];
  for (const batch of chunk(unique, 50)) {
    const where = [
      `${mapping.contactField!} IN (${batch.map(quote).join(",")})`,
      ...(mapping.matchField && mapping.matchValue != null
        ? [`${mapping.matchField} = ${quote(mapping.matchValue)}`]
        : []),
    ].join(" AND ");
    const query = `SELECT Id, ${mapping.contactField!}, ${mapping.fieldName} FROM ${mapping.objectName} WHERE ${where}`;
    all.push(...(await queryAllPages(query, mapping.orgId)));
  }
  const byContact = new Map<string, Record<string, any>[]>();
  for (const record of all) {
    const contactId = record[mapping.contactField!];
    if (typeof contactId === "string" && sfId(contactId))
      byContact.set(contactId, [...(byContact.get(contactId) ?? []), record]);
  }
  return byContact;
}

async function matchOutboundForMapping(mapping: PreferenceSalesforceMapping) {
  const events = await db.preferenceSyncEvent.findMany({
    where: {
      orgId: mapping.orgId,
      mappingId: mapping.id,
      mappingVersion: mapping.version,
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

  const contactsByEmail = await queryContactsForEmails(
    events.map((event) => event.email!),
    mapping,
  );
  const isContact = mapping.objectName === "Contact";
  const singleContactIds = isContact
    ? []
    : events
        .map((event) => contactsByEmail.get(event.email!) ?? [])
        .filter((records) => records.length === 1)
        .map((records) => String(records[0].Id));
  const childrenByContact =
    !isContact && singleContactIds.length
      ? await queryChildRecordsForContacts(singleContactIds, mapping)
      : new Map<string, Record<string, any>[]>();

  const processedAt = new Date();
  await db.$transaction(
    events.map((event) => {
      const contacts = contactsByEmail.get(event.email!) ?? [];
      if (!contacts.length)
        return db.preferenceSyncEvent.update({
          where: { id: event.id },
          data: {
            status: "unmatched",
            salesforceContactId: null,
            salesforceRecordId: null,
            error: "No Salesforce Contact matched this email address.",
            processedAt,
          },
        });

      if (isContact) {
        if (contacts.length > 1) {
          const allMatch = contacts.every(
            (record) =>
              interpretSalesforceValue(mapping, record[mapping.fieldName]) ===
              event.optedIn,
          );
          return db.preferenceSyncEvent.update({
            where: { id: event.id },
            data: allMatch
              ? {
                  status: "already_synced",
                  salesforceContactId: contacts[0].Id,
                  salesforceRecordId: contacts[0].Id,
                  error: null,
                  processedAt,
                }
              : {
                  status: "ambiguous",
                  salesforceContactId: null,
                  salesforceRecordId: null,
                  error:
                    "Multiple Salesforce Contacts share this email address.",
                  processedAt,
                },
          });
        }
        const contact = contacts[0];
        const alreadyMatches =
          interpretSalesforceValue(mapping, contact[mapping.fieldName]) ===
          event.optedIn;
        return db.preferenceSyncEvent.update({
          where: { id: event.id },
          data: alreadyMatches
            ? {
                status: "already_synced",
                salesforceContactId: contact.Id,
                salesforceRecordId: contact.Id,
                error: null,
                processedAt,
              }
            : {
                status: "pending",
                salesforceContactId: contact.Id,
                salesforceRecordId: contact.Id,
                error: null,
                processedAt: null,
              },
        });
      }

      if (contacts.length > 1)
        return db.preferenceSyncEvent.update({
          where: { id: event.id },
          data: {
            status: "ambiguous",
            salesforceContactId: null,
            salesforceRecordId: null,
            error: "Multiple Salesforce Contacts share this email address.",
            processedAt,
          },
        });

      const contact = contacts[0];
      const children = childrenByContact.get(contact.Id) ?? [];
      if (children.length > 1)
        return db.preferenceSyncEvent.update({
          where: { id: event.id },
          data: {
            status: "ambiguous",
            salesforceContactId: contact.Id,
            salesforceRecordId: null,
            error: `Multiple matching ${mapping.objectName} records exist for this Contact.`,
            processedAt,
          },
        });
      if (children.length === 1) {
        const child = children[0];
        const alreadyMatches =
          interpretSalesforceValue(mapping, child[mapping.fieldName]) ===
          event.optedIn;
        return db.preferenceSyncEvent.update({
          where: { id: event.id },
          data: alreadyMatches
            ? {
                status: "already_synced",
                salesforceContactId: contact.Id,
                salesforceRecordId: child.Id,
                error: null,
                processedAt,
              }
            : {
                status: "pending",
                salesforceContactId: contact.Id,
                salesforceRecordId: child.Id,
                error: null,
                processedAt: null,
              },
        });
      }
      return db.preferenceSyncEvent.update({
        where: { id: event.id },
        data: {
          status: "pending",
          salesforceContactId: contact.Id,
          salesforceRecordId: null,
          error: null,
          processedAt: null,
        },
      });
    }),
  );
}

function failedSyncEvent(
  event: { id: string; attempts: number },
  error: string,
) {
  const delayMinutes = Math.min(24 * 60, 2 ** event.attempts * 5);
  return db.preferenceSyncEvent.update({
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

function compositeErrors(item: any, fallback: string) {
  return (
    (Array.isArray(item?.errors) ? item.errors : [])
      .map(
        (error: any) =>
          `${error.statusCode || "ERROR"}: ${error.message || "Update failed"}`,
      )
      .join(" ") || fallback
  );
}

async function writeOutboundForMapping(
  mapping: PreferenceSalesforceMapping,
  guard: () => Promise<void>,
) {
  const events = await db.preferenceSyncEvent.findMany({
    where: {
      orgId: mapping.orgId,
      mappingId: mapping.id,
      mappingVersion: mapping.version,
      direction: TO_SALESFORCE,
      status: { in: ["pending", "failed"] },
      salesforceContactId: { not: null },
      attempts: { lt: MAX_RETRY_ATTEMPTS },
      availableAt: { lte: new Date() },
    },
    orderBy: { recordedAt: "asc" },
    take: 100,
  });
  if (!events.length) return;

  // Deduplicate by target record ID for updates so Salesforce composite PATCH never rejects duplicate IDs.
  const seenUpdateIds = new Set<string>();
  const updates = events.filter((event) => {
    if (!event.salesforceRecordId) return false;
    if (seenUpdateIds.has(event.salesforceRecordId)) return false;
    seenUpdateIds.add(event.salesforceRecordId);
    return true;
  });
  const creates =
    mapping.objectName === "Contact"
      ? []
      : events.filter((event) => !event.salesforceRecordId);

  if (updates.length) {
    const result = await providerRequest(
      "salesforce",
      `/services/data/${SF_VERSION}/composite/sobjects`,
      {
        method: "PATCH",
        body: JSON.stringify({
          allOrNone: false,
          records: updates.map((event) => ({
            attributes: { type: mapping.objectName },
            Id: event.salesforceRecordId,
            [mapping.fieldName]: serializePreferenceValue(
              mapping,
              event.optedIn,
            ),
          })),
        }),
      },
      { externalId: mapping.orgId, beforeRequest: guard, timeoutMs: 12000 },
    );
    if (!Array.isArray(result) || result.length !== updates.length)
      throw new AppError(
        `Salesforce returned an incomplete ${mapping.objectName} update.`,
        502,
      );
    await db.$transaction(
      updates.map((event, index) => {
        const item = result[index];
        return item?.success
          ? db.preferenceSyncEvent.update({
              where: { id: event.id },
              data: {
                status: "written",
                attempts: { increment: 1 },
                error: null,
                processedAt: new Date(),
              },
            })
          : failedSyncEvent(
              event,
              compositeErrors(
                item,
                `Salesforce rejected updating ${mapping.objectName}.${mapping.fieldName}.`,
              ),
            );
      }),
    );
  }

  if (creates.length) {
    const result = await providerRequest(
      "salesforce",
      `/services/data/${SF_VERSION}/composite/sobjects`,
      {
        method: "POST",
        body: JSON.stringify({
          allOrNone: false,
          records: creates.map((event) => ({
            attributes: { type: mapping.objectName },
            [mapping.contactField!]: event.salesforceContactId,
            ...(mapping.matchField && mapping.matchValue != null
              ? { [mapping.matchField]: mapping.matchValue }
              : {}),
            [mapping.fieldName]: serializePreferenceValue(
              mapping,
              event.optedIn,
            ),
          })),
        }),
      },
      { externalId: mapping.orgId, beforeRequest: guard, timeoutMs: 12000 },
    );
    if (!Array.isArray(result) || result.length !== creates.length)
      throw new AppError(
        `Salesforce returned an incomplete ${mapping.objectName} create response.`,
        502,
      );
    await db.$transaction(
      creates.map((event, index) => {
        const item = result[index];
        return item?.success
          ? db.preferenceSyncEvent.update({
              where: { id: event.id },
              data: {
                status: "created",
                salesforceRecordId:
                  typeof item.id === "string" ? item.id : null,
                attempts: { increment: 1 },
                error: null,
                processedAt: new Date(),
              },
            })
          : failedSyncEvent(
              event,
              compositeErrors(
                item,
                `Salesforce rejected creating ${mapping.objectName}.`,
              ),
            );
      }),
    );
  }
}

export async function runSalesforcePreferenceSync() {
  const lease = new Date(Date.now() + 55000);
  const acquired = await db.salesforcePreferenceSync.updateMany({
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
    const sync = await db.salesforcePreferenceSync.findUniqueOrThrow({
      where: { id: SYNC_ID },
    });
    const account = await salesforceAccount();
    if (account.externalId !== sync.orgId)
      throw new AppError(
        "The connected Salesforce org changed. Pause and re-enable preference sync.",
        409,
      );
    const guard = async () => {
      const current = await db.salesforcePreferenceSync.findUnique({
        where: { id: SYNC_ID },
      });
      if (
        !current?.enabled ||
        current.orgId !== sync.orgId ||
        current.leaseUntil?.getTime() !== lease.getTime() ||
        lease.getTime() - Date.now() < 15000
      )
        throw new AppError(
          "Preference sync lease expired. Run sync again.",
          409,
        );
    };

    const mappings = await db.preferenceSalesforceMapping.findMany({
      where: { orgId: sync.orgId! },
      orderBy: { createdAt: "asc" },
    });
    // Run all inbound scans before outbound writes so sibling mappings on Contact
    // or a 1:1 Preference object do not read each other's mid-run writes as stale.
    let allScansDone = true;
    for (const mapping of mappings) {
      const scan = await scanMappingInbound(mapping, guard);
      if (!scan.done) allScansDone = false;
    }
    for (const mapping of mappings) {
      await queueOutboundForMapping(mapping);
      await matchOutboundForMapping(mapping);
      await writeOutboundForMapping(mapping, guard);
    }

    await db.salesforcePreferenceSync.updateMany({
      where: { id: SYNC_ID, leaseUntil: lease },
      data: {
        leaseUntil: null,
        ...(allScansDone ? { lastCompletedAt: new Date() } : {}),
      },
    });
    return { ran: true, mappings: mappings.length };
  } catch (error) {
    await db.salesforcePreferenceSync.updateMany({
      where: { id: SYNC_ID, leaseUntil: lease },
      data: { leaseUntil: null, error: publicError(error).error },
    });
    throw error;
  }
}
