import {
  CONTACT_MERGE_TAG_PATTERN,
  effectiveContactMergeTagFallback,
  findConstantContactMergeTags,
  findContactMergeTags,
  FUNRAISIN_FIELDS,
  parseMergeTagFallback,
} from "./template-merge-tags";
import { Prisma } from "@prisma/client";
import type { TemplateContent } from "@templatical/types";
import type { QueryFilter, QueryGroup } from "./query-builder";
import { buildContactQuery } from "./query-builder";
import { db } from "./db";
import { AppError, publicError, transientError } from "./errors";
import { renderCampaignHtml } from "./campaign-email";
import { normalizeFooterContent } from "./email-footers";
import { marketingConsentReadiness } from "./consent-readiness";
import { runSalesforceSuppressionSync } from "./suppressions";
import { startPull } from "./audiences";
import {
  oneClickUnsubscribeUrl,
  preferenceUrl,
  validatePreferenceCategories,
} from "./preferences";
import {
  instrumentCampaignHtml,
  persistCampaignLinks,
  recipientTrackingKey,
} from "./campaign-tracking";
import {
  MailgunRateLimitError,
  mailgunApiBase,
  mailgunStatus,
  resolveMailgunSendingDomain,
  sendMailgunBatch,
} from "./mailgun";

export type AudienceSelection = {
  audienceIds: string[];
  exclusionAudienceIds: string[];
  manualExclusions: string[];
  exclusionRules: QueryGroup;
  preferenceCategoryId?: string | null;
  preferenceExclusionIds?: string[];
};

type RecipientRow = {
  email: string;
  name: string | null;
  salesforceId: string | null;
  personId?: string | null;
  data: Record<string, unknown>;
  sourceRows: bigint;
  optedOut: boolean;
  audienceExcluded: boolean;
  fieldExcluded: boolean;
  manuallyExcluded: boolean;
  suppressed: boolean;
  deliveryBlocked: boolean;
  categoryMissing: boolean;
  preferenceExcluded: boolean;
};

type SummaryCounts = {
  source: number;
  duplicates: number;
  optedOut: number;
  excluded: number;
  fieldExcluded: number;
  manuallyExcluded: number;
  suppressed: number;
  deliveryBlocked: number;
  categoryMissing: number;
  preferenceExcluded: number;
  marketingOptOutsIncluded: number;
  recipients: number;
};

export type MailgunMergeSlot = {
  key: string;
  field: string;
  fallback: string;
};

const active = ["pending", "sending"];
const MAILGUN_BATCH_SIZE = 1000;
const MAILGUN_BATCH_CONCURRENCY = 4;
const SEND_LOOP_BUDGET_MS = 180_000;
const SEND_LEASE_MS = 240_000;

export function uniqueEmails(values: string[]) {
  return [...new Set(values.map((value) => value.trim().toLowerCase()))].filter(
    Boolean,
  );
}

const SUPPORTED_MERGE_FIELDS: Readonly<Record<string, string>> = {
  FirstName: "first_name",
  LastName: "last_name",
  Email: "email",
  ...Object.fromEntries(FUNRAISIN_FIELDS.map((field) => [field, field])),
};

function assertNoLeftoverConstantContactTags(html: string) {
  const leftover = findConstantContactMergeTags(html);
  if (leftover.length)
    throw new AppError(
      `This email still contains unconverted Constant Contact merge tags (${leftover.slice(0, 3).join(", ")}). Replace them with Mito News merge tags like {{contact.FirstName|there}} before sending.`,
      409,
    );
}

function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character]!,
  );
}

export function prepareMailgunHtml(
  html: string,
  options: { serviceNotice: boolean },
): { html: string; slots: MailgunMergeSlot[] } {
  assertNoLeftoverConstantContactTags(html);
  if (options.serviceNotice && /\{\{\s*unsubscribe_url\s*\}\}/.test(html))
    throw new AppError(
      "Service notices cannot contain an unsubscribe link. Remove the unsubscribe merge tag before sending.",
      409,
    );

  const unsupported: string[] = [];
  const slots: MailgunMergeSlot[] = [];
  const slotByPair = new Map<string, string>();
  const usedKeys = new Set<string>([
    "tracking_id",
    "preference_url",
    "one_click_unsubscribe_url",
  ]);

  let prepared = html
    .replace(/\{\{\s*unsubscribe_url\s*\}\}/g, "%recipient.preference_url%")
    .replace(
      CONTACT_MERGE_TAG_PATTERN,
      (full, field: string, rawFallback?: string) => {
        const baseKey = SUPPORTED_MERGE_FIELDS[field];
        if (!baseKey) {
          unsupported.push(field);
          return full;
        }
        const parsed = parseMergeTagFallback(rawFallback);
        if (parsed.invalidReason) throw new AppError(parsed.invalidReason, 409);
        const fallback = effectiveContactMergeTagFallback(field, parsed) ?? "";
        const pairKey = `${field}\0${fallback}`;
        let key = slotByPair.get(pairKey);
        if (!key) {
          key = baseKey;
          let suffix = 2;
          while (usedKeys.has(key)) {
            key = `${baseKey}_${suffix++}`;
          }
          usedKeys.add(key);
          slotByPair.set(pairKey, key);
          slots.push({ key, field, fallback });
        }
        return `%recipient.${key}%`;
      },
    );

  if (unsupported.length)
    throw new AppError(
      `This email uses merge fields that are not ready for delivery: ${[...new Set(unsupported)].join(", ")}. Remove them or use FirstName, LastName, and Email.`,
      409,
    );

  if (
    !options.serviceNotice &&
    !prepared.includes("%recipient.preference_url%")
  ) {
    const preferences =
      '<p style="font-size:12px;color:#666;text-align:center"><a href="%recipient.preference_url%">Manage email preferences or unsubscribe</a></p>';
    prepared = prepared.includes("</body>")
      ? prepared.replace("</body>", `${preferences}</body>`)
      : `${prepared}${preferences}`;
  }

  return { html: prepared, slots };
}

export function prepareBroadcastHtml(html: string) {
  return prepareMailgunHtml(html, { serviceNotice: false }).html;
}

export function buildMailgunRecipientVariables(
  recipient: {
    email: string;
    name: string | null;
    trackingKey?: string | null;
    data?: unknown;
  },
  slots: readonly MailgunMergeSlot[],
  sendId: string,
  serviceNotice: boolean,
): Record<string, string> {
  const parts = (recipient.name || "").trim().split(/\s+/).filter(Boolean);
  const baseValues: Record<string, string> = {
    FirstName: parts[0] || "",
    LastName: parts.slice(1).join(" "),
    Email: recipient.email,
  };
  const data =
    recipient.data && typeof recipient.data === "object"
      ? (recipient.data as Record<string, unknown>)
      : {};
  const variables: Record<string, string> = {
    tracking_id: recipient.trackingKey || recipientTrackingKey(recipient.email),
  };
  if (!serviceNotice) {
    variables.preference_url = preferenceUrl(recipient.email);
    variables.one_click_unsubscribe_url = oneClickUnsubscribeUrl(
      recipient.email,
      sendId,
    );
  }
  for (const slot of slots) {
    if (slot.field in baseValues) {
      variables[slot.key] = escapeHtml(baseValues[slot.field] || slot.fallback);
    } else {
      const raw = data[slot.field];
      const value =
        raw !== null && raw !== undefined && raw !== ""
          ? String(raw)
          : slot.fallback;
      variables[slot.key] = escapeHtml(value);
    }
  }
  return variables;
}

export function prepareServiceNoticeHtml(
  html: string,
  recipient: { email: string; name: string | null; data?: unknown },
) {
  if (/\{\{\s*unsubscribe_url\s*\}\}/.test(html))
    throw new AppError(
      "Service notices cannot contain an unsubscribe link. Remove the unsubscribe merge tag before sending.",
      409,
    );
  return personalizeContactHtml(html, recipient);
}

export function personalizeContactHtml(
  html: string,
  recipient: { email: string; name: string | null; data?: unknown },
) {
  assertNoLeftoverConstantContactTags(html);
  const parts = (recipient.name || "").trim().split(/\s+/).filter(Boolean);
  const baseValues: Record<string, string> = {
    FirstName: parts[0] || "",
    LastName: parts.slice(1).join(" "),
    Email: recipient.email,
  };
  const data =
    recipient.data && typeof recipient.data === "object"
      ? (recipient.data as Record<string, unknown>)
      : {};
  const unsupported: string[] = [];
  const prepared = html.replace(
    CONTACT_MERGE_TAG_PATTERN,
    (full, field: string, rawFallback?: string) => {
      const parsed = parseMergeTagFallback(rawFallback);
      if (parsed.invalidReason) throw new AppError(parsed.invalidReason, 409);
      const fallback = effectiveContactMergeTagFallback(field, parsed) ?? "";
      if (field in baseValues) {
        return escapeHtml(baseValues[field] || fallback);
      }
      if ((FUNRAISIN_FIELDS as readonly string[]).includes(field)) {
        const raw = data[field];
        const value =
          raw !== null && raw !== undefined && raw !== ""
            ? String(raw)
            : fallback;
        return escapeHtml(value);
      }
      unsupported.push(field);
      return full;
    },
  );
  if (unsupported.length)
    throw new AppError(
      `This email uses merge fields that are not ready for delivery: ${[...new Set(unsupported)].join(", ")}. Remove them or use FirstName, LastName, and Email.`,
      409,
    );
  return prepared;
}

export function recipientIsEligible(
  row: Pick<
    RecipientRow,
    | "optedOut"
    | "audienceExcluded"
    | "fieldExcluded"
    | "manuallyExcluded"
    | "suppressed"
    | "deliveryBlocked"
    | "categoryMissing"
    | "preferenceExcluded"
  >,
  serviceNotice: boolean,
) {
  if (
    row.audienceExcluded ||
    row.fieldExcluded ||
    row.manuallyExcluded ||
    row.deliveryBlocked
  )
    return false;
  if (serviceNotice) return true;
  return (
    !row.categoryMissing &&
    !row.preferenceExcluded &&
    !row.optedOut &&
    !row.suppressed
  );
}

async function resolveRuns(ids: string[], label: string) {
  if (!ids.length) return [];
  const audiences = await db.audience.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      runs: {
        where: { status: "completed" },
        orderBy: { finishedAt: "desc" },
        take: 1,
        select: { id: true },
      },
    },
  });
  if (
    audiences.length !== ids.length ||
    audiences.some((audience) => !audience.runs[0])
  )
    throw new AppError(
      `Every ${label} audience needs a completed Salesforce snapshot.`,
      409,
    );
  const byId = new Map(
    audiences.map((audience) => [audience.id, audience.runs[0]!.id]),
  );
  return ids.map((id) => byId.get(id)!);
}

async function campaignRuns(
  includeIds: string[],
  selectedExcludeIds: string[],
) {
  const audienceIds = [...new Set(includeIds)];
  const included = await db.audience.findMany({
    where: { id: { in: audienceIds } },
    select: { id: true, exclusionAudienceIds: true },
  });
  if (included.length !== audienceIds.length)
    throw new AppError("An included audience is unavailable.", 409);
  const exclusionAudienceIds = [
    ...new Set([
      ...selectedExcludeIds.filter((id) => !audienceIds.includes(id)),
      ...included.flatMap((audience) => audience.exclusionAudienceIds ?? []),
    ]),
  ];
  const [includeRunIds, excludeRunIds] = await Promise.all([
    resolveRuns(audienceIds, "included"),
    resolveRuns(exclusionAudienceIds, "excluded"),
  ]);
  return { audienceIds, exclusionAudienceIds, includeRunIds, excludeRunIds };
}

function recipientBaseCteSql(
  includeRunIds: string[],
  excludeRunIds: string[],
  manual: string[],
  rules: QueryGroup,
  preferenceCategoryId: string | null = null,
  preferenceExclusionIds: string[] = [],
  includePayloadColumns = true,
) {
  const excludedRuns = excludeRunIds.length
    ? Prisma.sql`AND x."runId" IN (${Prisma.join(excludeRunIds)})`
    : Prisma.sql`AND FALSE`;
  const manualMatch = manual.length
    ? Prisma.sql`i.email IN (${Prisma.join(manual)})`
    : Prisma.sql`FALSE`;
  const fieldMatch = campaignExclusionSql(rules);
  const payloadSelect = includePayloadColumns
    ? Prisma.sql`,
        (ARRAY_AGG(m.name ORDER BY m."fieldExcluded", (m.data ? 'FunraisinEventName') DESC,
          array_position(ARRAY[${Prisma.join(includeRunIds)}]::text[], m."runId"), m."salesforceId", m."personId"))[1] AS name,
        (ARRAY_AGG(m.data ORDER BY m."fieldExcluded", (m.data ? 'FunraisinEventName') DESC,
          array_position(ARRAY[${Prisma.join(includeRunIds)}]::text[], m."runId"), m."salesforceId", m."personId"))[1] AS data,
        (ARRAY_AGG(m."salesforceId" ORDER BY m."fieldExcluded", (m.data ? 'FunraisinEventName') DESC,
          array_position(ARRAY[${Prisma.join(includeRunIds)}]::text[], m."runId"), m."salesforceId", m."personId"))[1] AS "salesforceId",
        (ARRAY_AGG(m."personId" ORDER BY m."fieldExcluded", (m.data ? 'FunraisinEventName') DESC,
          array_position(ARRAY[${Prisma.join(includeRunIds)}]::text[], m."runId"), m."salesforceId", m."personId"))[1] AS "personId"`
    : Prisma.empty;

  return Prisma.sql`
    WITH candidates AS (
      SELECT m.*, (p."optedOut" OR EXISTS (SELECT 1 FROM "forcemultiplier"."Person" shared WHERE shared."orgId"=p."orgId" AND shared.email=m."normalizedEmail" AND shared."optedOut" AND shared."mergedIntoId" IS NULL)) AS "currentOptedOut", p.id AS "currentPersonId", (COALESCE(${fieldMatch}, FALSE) OR p.unavailable OR EXISTS (
        SELECT 1 FROM "forcemultiplier"."Person" shared WHERE shared."orgId"=p."orgId"
          AND shared.email=m."normalizedEmail" AND shared.unavailable AND shared."mergedIntoId" IS NULL
      )) AS "fieldExcluded",
      EXISTS (
        SELECT 1 FROM "forcemultiplier"."PersonEmail" pe
        JOIN "forcemultiplier"."Suppression" s ON s.email = pe.email
        WHERE pe."personId" = p.id
          AND s.kind IN ('global_unsubscribe', 'marketing_unsubscribe')
          AND NOT EXISTS (SELECT 1 FROM "forcemultiplier"."MarketingResubscription" consent
            WHERE consent.email = m."normalizedEmail" AND consent.status = 'completed'
              AND consent."consentAt" > COALESCE(s."occurredAt", s."createdAt") AND consent."createdAt" > s."createdAt")
      ) AS "aliasSuppressed"
      FROM "forcemultiplier"."AudienceMember" m
      JOIN "forcemultiplier"."Person" original ON original.id = m."personId"
      JOIN "forcemultiplier"."Person" p ON p.id = COALESCE(original."mergedIntoId", original.id)
      WHERE m."runId" IN (${Prisma.join(includeRunIds)})
        AND m."normalizedEmail" IS NOT NULL
    ), included AS (
      SELECT m."normalizedEmail" AS email${payloadSelect},
        COUNT(*) AS "sourceRows",
        BOOL_OR(m."optedOut" OR m."currentOptedOut") AS "optedOut",
        BOOL_AND(m."fieldExcluded") AS "fieldExcluded",
        BOOL_OR(m."aliasSuppressed") AS "aliasSuppressed"
      FROM candidates m
      GROUP BY m."normalizedEmail"
    ), evaluated AS (
      SELECT i.*,
        EXISTS (
          SELECT 1 FROM "forcemultiplier"."AudienceMember" x
          WHERE x."normalizedEmail" = i.email ${excludedRuns}
        ) AS "audienceExcluded",
        ${manualMatch} AS "manuallyExcluded",
        (EXISTS (
          SELECT 1 FROM "forcemultiplier"."Suppression" s
          WHERE s.email = i.email AND s.kind IN ('global_unsubscribe', 'marketing_unsubscribe')
        ) OR i."aliasSuppressed" OR EXISTS (
          SELECT 1 FROM "forcemultiplier"."UnsubscribeEvent" u
          WHERE LOWER(u.email) = i.email
            AND NOT EXISTS (
              SELECT 1 FROM "forcemultiplier"."MarketingResubscription" consent
              WHERE consent.email = i.email AND consent.status = 'completed'
                AND consent."consentAt" > u."optOutAt"
                AND consent."createdAt" > u."discoveredAt"
            )
        )) AS suppressed,
        EXISTS (
          SELECT 1 FROM "forcemultiplier"."Suppression" s
          WHERE s.email = i.email
            AND s.kind NOT IN ('global_unsubscribe', 'marketing_unsubscribe')
        ) AS "deliveryBlocked",
        ${
          preferenceCategoryId
            ? Prisma.sql`EXISTS (
          SELECT 1 FROM "forcemultiplier"."CategoryPreference" cp
          WHERE cp.email=i.email AND cp."categoryId"=${preferenceCategoryId} AND NOT cp."optedIn"
        )`
            : Prisma.sql`FALSE`
        } AS "categoryMissing",
        ${
          preferenceExclusionIds.length
            ? Prisma.sql`EXISTS (
          SELECT 1 FROM "forcemultiplier"."CategoryPreference" cp
          WHERE cp.email=i.email AND cp."categoryId" IN (${Prisma.join(preferenceExclusionIds)}) AND cp."optedIn"
        )`
            : Prisma.sql`FALSE`
        } AS "preferenceExcluded"
      FROM included i
    )`;
}

export async function recipientRows(
  includeRunIds: string[],
  excludeRunIds: string[],
  manual: string[],
  rules: QueryGroup,
  sample?: { search?: string; emails?: string[]; serviceNotice: boolean },
  preferenceCategoryId: string | null = null,
  preferenceExclusionIds: string[] = [],
) {
  if (!includeRunIds.length) return [];
  const search = `%${(sample?.search || "").replace(/[\\%_]/g, "\\$&")}%`;
  const cte = recipientBaseCteSql(
    includeRunIds,
    excludeRunIds,
    manual,
    rules,
    preferenceCategoryId,
    preferenceExclusionIds,
    true,
  );
  return db.$queryRaw<RecipientRow[]>(Prisma.sql`
    ${cte}
    SELECT * FROM evaluated candidates
    ${
      sample
        ? Prisma.sql`WHERE NOT "audienceExcluded" AND NOT "fieldExcluded"
      AND NOT "manuallyExcluded" AND NOT "deliveryBlocked"
      AND (${sample.serviceNotice} OR (NOT "categoryMissing" AND NOT "preferenceExcluded" AND NOT "optedOut" AND NOT suppressed))
      AND (email ILIKE ${search} ESCAPE '\\' OR name ILIKE ${search} ESCAPE '\\')
      ${sample.emails?.length ? Prisma.sql`AND email IN (${Prisma.join(sample.emails)})` : Prisma.empty}`
        : Prisma.empty
    }
    ORDER BY email
    ${sample ? Prisma.sql`LIMIT 25` : Prisma.empty}
  `);
}

type SqlSummaryRow = Record<keyof SummaryCounts, bigint | number>;

export async function recipientSummary(
  includeRunIds: string[],
  excludeRunIds: string[],
  manual: string[],
  rules: QueryGroup,
  serviceNotice: boolean,
  preferenceCategoryId: string | null = null,
  preferenceExclusionIds: string[] = [],
): Promise<SummaryCounts> {
  if (!includeRunIds.length) return summary([], serviceNotice);
  const cte = recipientBaseCteSql(
    includeRunIds,
    excludeRunIds,
    manual,
    rules,
    serviceNotice ? null : preferenceCategoryId,
    serviceNotice ? [] : preferenceExclusionIds,
    false,
  );
  const rows = await db.$queryRaw<(SqlSummaryRow | RecipientRow)[]>(Prisma.sql`
    ${cte}
    SELECT
      COALESCE(SUM("sourceRows"), 0) AS source,
      COALESCE(SUM(GREATEST("sourceRows" - 1, 0)), 0) AS duplicates,
      COUNT(*) FILTER (WHERE "audienceExcluded") AS excluded,
      COUNT(*) FILTER (WHERE NOT "audienceExcluded" AND "fieldExcluded") AS "fieldExcluded",
      COUNT(*) FILTER (WHERE NOT "audienceExcluded" AND NOT "fieldExcluded" AND "manuallyExcluded") AS "manuallyExcluded",
      COUNT(*) FILTER (WHERE NOT "audienceExcluded" AND NOT "fieldExcluded" AND NOT "manuallyExcluded" AND "deliveryBlocked") AS "deliveryBlocked",
      COUNT(*) FILTER (WHERE NOT "audienceExcluded" AND NOT "fieldExcluded" AND NOT "manuallyExcluded" AND NOT "deliveryBlocked" AND NOT ${serviceNotice} AND "preferenceExcluded") AS "preferenceExcluded",
      COUNT(*) FILTER (WHERE NOT "audienceExcluded" AND NOT "fieldExcluded" AND NOT "manuallyExcluded" AND NOT "deliveryBlocked" AND NOT ${serviceNotice} AND NOT "preferenceExcluded" AND "categoryMissing") AS "categoryMissing",
      COUNT(*) FILTER (WHERE NOT "audienceExcluded" AND NOT "fieldExcluded" AND NOT "manuallyExcluded" AND NOT "deliveryBlocked" AND NOT ${serviceNotice} AND NOT "preferenceExcluded" AND NOT "categoryMissing" AND "optedOut") AS "optedOut",
      COUNT(*) FILTER (WHERE NOT "audienceExcluded" AND NOT "fieldExcluded" AND NOT "manuallyExcluded" AND NOT "deliveryBlocked" AND NOT ${serviceNotice} AND NOT "preferenceExcluded" AND NOT "categoryMissing" AND NOT "optedOut" AND suppressed) AS suppressed,
      COUNT(*) FILTER (WHERE NOT "audienceExcluded" AND NOT "fieldExcluded" AND NOT "manuallyExcluded" AND NOT "deliveryBlocked" AND (${serviceNotice} OR (NOT "preferenceExcluded" AND NOT "categoryMissing" AND NOT "optedOut" AND NOT suppressed))) AS recipients,
      COUNT(*) FILTER (WHERE NOT "audienceExcluded" AND NOT "fieldExcluded" AND NOT "manuallyExcluded" AND NOT "deliveryBlocked" AND ${serviceNotice} AND ("optedOut" OR suppressed)) AS "marketingOptOutsIncluded"
    FROM evaluated
  `);
  const first = rows[0];
  if (
    first &&
    "recipients" in first &&
    typeof first.recipients !== "undefined"
  ) {
    return {
      source: Number(first.source ?? 0),
      duplicates: Number(first.duplicates ?? 0),
      optedOut: Number(first.optedOut ?? 0),
      excluded: Number(first.excluded ?? 0),
      fieldExcluded: Number(first.fieldExcluded ?? 0),
      manuallyExcluded: Number(first.manuallyExcluded ?? 0),
      suppressed: Number(first.suppressed ?? 0),
      deliveryBlocked: Number(first.deliveryBlocked ?? 0),
      categoryMissing: Number(first.categoryMissing ?? 0),
      preferenceExcluded: Number(first.preferenceExcluded ?? 0),
      marketingOptOutsIncluded: Number(first.marketingOptOutsIncluded ?? 0),
      recipients: Number(first.recipients ?? 0),
    };
  }
  return summary(rows as RecipientRow[], serviceNotice);
}

function summary(rows: RecipientRow[], serviceNotice: boolean): SummaryCounts {
  const counts: SummaryCounts = {
    source: 0,
    duplicates: 0,
    optedOut: 0,
    excluded: 0,
    fieldExcluded: 0,
    manuallyExcluded: 0,
    suppressed: 0,
    deliveryBlocked: 0,
    categoryMissing: 0,
    preferenceExcluded: 0,
    marketingOptOutsIncluded: 0,
    recipients: 0,
  };
  for (const row of rows) {
    const sourceRows = Number(row.sourceRows);
    counts.source += sourceRows;
    counts.duplicates += Math.max(0, sourceRows - 1);
    if (row.audienceExcluded) counts.excluded++;
    else if (row.fieldExcluded) counts.fieldExcluded++;
    else if (row.manuallyExcluded) counts.manuallyExcluded++;
    else if (row.deliveryBlocked) counts.deliveryBlocked++;
    else if (!serviceNotice && row.preferenceExcluded)
      counts.preferenceExcluded++;
    else if (!serviceNotice && row.categoryMissing) counts.categoryMissing++;
    else if (!serviceNotice && row.optedOut) counts.optedOut++;
    else if (!serviceNotice && row.suppressed) counts.suppressed++;
    else {
      counts.recipients++;
      if (serviceNotice && (row.optedOut || row.suppressed))
        counts.marketingOptOutsIncluded++;
    }
  }
  return counts;
}

function fieldText(field: string) {
  return Prisma.sql`m.data #>> ARRAY[${Prisma.join(field.split("."))}]::text[]`;
}

function exclusionFilterSql(filter: QueryFilter) {
  const field = fieldText(filter.field);
  const value = filter.value.trim();
  if (filter.operator === "is_null") return Prisma.sql`${field} IS NULL`;
  if (filter.operator === "not_null") return Prisma.sql`${field} IS NOT NULL`;
  if (["contains", "starts"].includes(filter.operator)) {
    const escaped = value.replace(/[\\%_]/g, "\\$&");
    return Prisma.sql`${field} ILIKE ${filter.operator === "contains" ? `%${escaped}%` : `${escaped}%`} ESCAPE '\\'`;
  }
  if (["includes", "excludes"].includes(filter.operator)) {
    const includes = Prisma.sql`LOWER(${value}) = ANY(string_to_array(LOWER(COALESCE(${field}, '')), ';'))`;
    return filter.operator === "includes"
      ? includes
      : Prisma.sql`NOT (${includes})`;
  }
  const operator = filter.operator;
  if (["currency", "double", "int", "long", "percent"].includes(filter.type)) {
    const numeric = Prisma.sql`CASE WHEN ${field} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${field})::numeric END`;
    const expected = Number(value);
    if (operator === "eq") return Prisma.sql`${numeric} = ${expected}`;
    if (operator === "neq") return Prisma.sql`${numeric} != ${expected}`;
    if (operator === "gt") return Prisma.sql`${numeric} > ${expected}`;
    if (operator === "gte") return Prisma.sql`${numeric} >= ${expected}`;
    if (operator === "lt") return Prisma.sql`${numeric} < ${expected}`;
    return Prisma.sql`${numeric} <= ${expected}`;
  }
  const actual =
    filter.type === "boolean" ? Prisma.sql`LOWER(${field})` : field;
  const expected = filter.type === "boolean" ? value.toLowerCase() : value;
  if (operator === "eq") return Prisma.sql`${actual} = ${expected}`;
  if (operator === "neq") return Prisma.sql`${actual} != ${expected}`;
  if (operator === "gt") return Prisma.sql`${actual} > ${expected}`;
  if (operator === "gte") return Prisma.sql`${actual} >= ${expected}`;
  if (operator === "lt") return Prisma.sql`${actual} < ${expected}`;
  return Prisma.sql`${actual} <= ${expected}`;
}

export function campaignExclusionSql(group: QueryGroup): Prisma.Sql {
  if (!group.items.length) return Prisma.sql`FALSE`;
  const parts = group.items.map((item) =>
    "items" in item ? campaignExclusionSql(item) : exclusionFilterSql(item),
  );
  return Prisma.sql`(${Prisma.join(parts, ` ${group.conjunction} `)})`;
}

async function validateExclusionRules(rules: QueryGroup, runIds: string[]) {
  try {
    buildContactQuery(rules);
  } catch (error) {
    throw new AppError((error as Error).message);
  }
  const runs = await db.pullRun.findMany({
    where: { id: { in: runIds } },
    select: { fields: true },
  });
  const captured = runs.map(
    (run) =>
      new Set(
        Array.isArray(run.fields)
          ? run.fields.filter(
              (field): field is string => typeof field === "string",
            )
          : [],
      ),
  );
  const common = new Set(captured[0] || []);
  for (const field of common)
    if (captured.some((fields) => !fields.has(field))) common.delete(field);
  const allowed = new Set([
    "Email",
    "FirstName",
    "LastName",
    "HasOptedOutOfEmail",
    ...common,
  ]);
  function check(group: QueryGroup) {
    for (const item of group.items) {
      if ("items" in item) check(item);
      else if (!allowed.has(item.field))
        throw new AppError(
          `Field ${item.field} is not stored in the selected audience snapshots. Add it to those audiences and pull them again.`,
          409,
        );
    }
  }
  check(rules);
}

export async function previewCampaignRecipients(
  campaignId: string,
  selection: AudienceSelection,
  options: {
    search?: string;
    emails?: string[];
    content?: TemplateContent;
  } = {},
) {
  const campaign = await db.campaign.findUnique({
    where: { id: campaignId },
    include: { footer: true },
  });
  if (!campaign) throw new AppError("Campaign not found.", 404);
  if (!selection.audienceIds.length)
    throw new AppError(
      "Choose a send audience before previewing recipients.",
      409,
    );
  const { includeRunIds, excludeRunIds } = await campaignRuns(
    selection.audienceIds,
    selection.exclusionAudienceIds,
  );
  await validatePreferenceCategories([
    ...(selection.preferenceCategoryId ? [selection.preferenceCategoryId] : []),
    ...(selection.preferenceExclusionIds ?? []),
  ]);
  await validateExclusionRules(selection.exclusionRules, includeRunIds);
  const emails = uniqueEmails(options.emails || []);
  if (emails.length > 2)
    throw new AppError("Choose at most two preview recipients.");
  if (options.content && !emails.length)
    throw new AppError("Choose a preview recipient.");
  const rows = (
    await recipientRows(
      includeRunIds,
      excludeRunIds,
      uniqueEmails(selection.manualExclusions),
      selection.exclusionRules,
      { search: options.search, emails, serviceNotice: campaign.serviceNotice },
      campaign.serviceNotice ? null : (selection.preferenceCategoryId ?? null),
      campaign.serviceNotice ? [] : (selection.preferenceExclusionIds ?? []),
    )
  ).filter(
    (row) =>
      recipientIsEligible(row, campaign.serviceNotice) &&
      (!emails.length || emails.includes(row.email)),
  );
  if (
    emails.length &&
    emails.some((email) => !rows.some((row) => row.email === email))
  )
    throw new AppError(
      "A selected recipient is no longer eligible. Load recipients again.",
      409,
    );
  const rendered = options.content
    ? await renderCampaignHtml(
        options.content,
        campaign.footer
          ? normalizeFooterContent(campaign.footer.content)
          : null,
      )
    : null;
  // Preview and test links cannot unsubscribe the sampled contact.
  const html = rendered?.replace(
    /\{\{\s*unsubscribe_url\s*\}\}/g,
    "#test-unsubscribe",
  );
  return rows.map((row) => ({
    email: row.email,
    name: row.name,
    ...(html !== undefined
      ? {
          html: campaign.serviceNotice
            ? prepareServiceNoticeHtml(rendered!, row)
            : personalizeContactHtml(html, row),
          missingFields: [
            ...new Set(
              findContactMergeTags(rendered!)
                .filter(
                  (tag) =>
                    (FUNRAISIN_FIELDS as readonly string[]).includes(
                      tag.field,
                    ) &&
                    !effectiveContactMergeTagFallback(tag.field, tag) &&
                    (row.data?.[tag.field] === null ||
                      row.data?.[tag.field] === undefined ||
                      row.data?.[tag.field] === ""),
                )
                .map((tag) => tag.field),
            ),
          ],
        }
      : {}),
  }));
}

export async function campaignAudienceOptions(campaignId: string) {
  const [campaign, audiences, preferenceCategories, settings] =
    await Promise.all([
      db.campaign.findUnique({
        where: { id: campaignId },
        select: {
          audienceIds: true,
          serviceNotice: true,
          exclusionAudienceIds: true,
          manualExclusions: true,
          exclusionRules: true,
          preferenceCategoryId: true,
          preferenceExclusionIds: true,
          send: {
            select: {
              id: true,
              status: true,
              counts: true,
              error: true,
              scheduledAt: true,
              finishedAt: true,
            },
          },
        },
      }),
      db.audience.findMany({
        orderBy: { name: "asc" },
        select: {
          id: true,
          name: true,
          fields: true,
          exclusionAudienceIds: true,
          runs: {
            where: { status: "completed" },
            orderBy: { finishedAt: "desc" },
            take: 1,
            select: { id: true, processed: true, finishedAt: true },
          },
        },
      }),
      db.preferenceCategory.findMany({
        orderBy: { title: "asc" },
        select: { id: true, title: true },
      }),
      db.workspaceSettings.findUnique({
        where: { id: "workspace" },
        select: { audienceFreshnessDays: true },
      }),
    ]);
  if (!campaign) throw new AppError("Campaign not found.", 404);
  return {
    ...campaign,
    preferenceCategories,
    audienceFreshnessDays: settings?.audienceFreshnessDays ?? 3,
    consent: campaign.serviceNotice ? null : await marketingConsentReadiness(),
    audiences: audiences.map((audience) => ({
      id: audience.id,
      name: audience.name,
      exclusionAudienceIds: audience.exclusionAudienceIds,
      fields: Array.isArray(audience.fields)
        ? audience.fields.filter(
            (field): field is string => typeof field === "string",
          )
        : [],
      snapshot: audience.runs[0] || null,
    })),
  };
}

export async function saveAndPreviewCampaignAudience(
  campaignId: string,
  selection: AudienceSelection,
) {
  const manualExclusions = uniqueEmails(selection.manualExclusions);
  const audienceIds = [...new Set(selection.audienceIds)];
  const exclusionAudienceIds = [
    ...new Set(selection.exclusionAudienceIds),
  ].filter((id) => !audienceIds.includes(id));
  const { includeRunIds, excludeRunIds } = audienceIds.length
    ? await campaignRuns(audienceIds, exclusionAudienceIds)
    : { includeRunIds: [], excludeRunIds: [] };
  if (audienceIds.length)
    await validateExclusionRules(selection.exclusionRules, includeRunIds);
  await validatePreferenceCategories([
    ...(selection.preferenceCategoryId ? [selection.preferenceCategoryId] : []),
    ...(selection.preferenceExclusionIds ?? []),
  ]);
  const campaign = await db.campaign.update({
    where: { id: campaignId },
    data: {
      audienceIds,
      exclusionAudienceIds,
      manualExclusions,
      exclusionRules: selection.exclusionRules as Prisma.InputJsonValue,
      preferenceCategoryId: selection.preferenceCategoryId ?? null,
      preferenceExclusionIds: selection.preferenceExclusionIds ?? [],
    },
    select: { serviceNotice: true },
  });
  if (!audienceIds.length) return summary([], campaign.serviceNotice);
  return recipientSummary(
    includeRunIds,
    excludeRunIds,
    manualExclusions,
    selection.exclusionRules,
    campaign.serviceNotice,
    selection.preferenceCategoryId ?? null,
    selection.preferenceExclusionIds ?? [],
  );
}

export async function startCampaignSend(
  campaignId: string,
  userId: string,
  scheduledAt: Date | null = null,
  refreshBeforeSend = false,
) {
  const campaign = await db.campaign.findUnique({
    where: { id: campaignId },
    include: { send: true, footer: true },
  });
  if (!campaign) throw new AppError("Campaign not found.", 404);
  if (campaign.send) return campaign.send;
  if (scheduledAt && campaign.serviceNotice)
    throw new AppError("Service notices cannot be scheduled.", 409);
  if (scheduledAt && scheduledAt <= new Date())
    throw new AppError("Choose a send time in the future.", 409);
  if (!campaign.audienceIds.length)
    throw new AppError("Choose at least one audience.");
  if (!campaign.serviceNotice && campaign.preferenceCategoryId === null)
    throw new AppError(
      "Choose an email category or No category before sending.",
      409,
    );
  if (
    !campaign.subject ||
    !campaign.fromName ||
    !campaign.fromEmail ||
    !campaign.replyToEmail
  )
    throw new AppError("Complete Send settings before sending.", 409);
  const footerContent = campaign.footer
    ? normalizeFooterContent(campaign.footer.content)
    : null;
  const { includeRunIds, excludeRunIds, exclusionAudienceIds } =
    await campaignRuns(campaign.audienceIds, campaign.exclusionAudienceIds);
  await validatePreferenceCategories([
    ...(campaign.preferenceCategoryId ? [campaign.preferenceCategoryId] : []),
    ...campaign.preferenceExclusionIds,
  ]);
  if (!campaign.serviceNotice) {
    const consent = await marketingConsentReadiness([
      ...includeRunIds,
      ...excludeRunIds,
    ]);
    if (!consent.ready && !consent.autoSyncable)
      throw new AppError(consent.reason!, 409);
  }
  const mailgun = await mailgunStatus();
  const sendingDomain = resolveMailgunSendingDomain(
    campaign.fromEmail,
    campaign.serviceNotice ? "service" : "marketing",
    mailgun.domains,
  );
  if (!sendingDomain)
    throw new AppError(
      "The From email must align with a verified Mailgun sending domain.",
      409,
    );
  try {
    return await db.campaignSend.create({
      data: {
        campaignId,
        status: "refreshing",
        content: campaign.content as Prisma.InputJsonValue,
        subject: campaign.subject,
        fromName: campaign.fromName,
        fromEmail: campaign.fromEmail,
        replyToEmail: campaign.replyToEmail,
        serviceNotice: campaign.serviceNotice,
        preferenceCategoryId: campaign.serviceNotice
          ? null
          : campaign.preferenceCategoryId,
        preferenceExclusionIds: campaign.serviceNotice
          ? []
          : campaign.preferenceExclusionIds,
        footerName: campaign.footer?.name ?? "No footer",
        footerContent:
          footerContent === null
            ? Prisma.JsonNull
            : (footerContent as unknown as Prisma.InputJsonValue),
        includeAudienceIds: campaign.audienceIds,
        excludeAudienceIds: exclusionAudienceIds,
        includeRunIds,
        excludeRunIds,
        manualExclusions: campaign.manualExclusions,
        exclusionRules: campaign.exclusionRules as Prisma.InputJsonValue,
        createdBy: userId,
        scheduledAt,
        refreshBeforeSend,
      },
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      const existing = await db.campaignSend.findUnique({
        where: { campaignId },
      });
      if (existing) return existing;
    }
    throw error;
  }
}

export async function cancelCampaignSend(campaignId: string) {
  const send = await db.campaignSend.findUnique({ where: { campaignId } });
  if (
    !send ||
    !send.scheduledAt ||
    !["pending", "refreshing", "waiting"].includes(send.status)
  )
    throw new AppError(
      "This campaign is no longer queued for cancellation.",
      409,
    );
  const changed = await db.campaignSend.updateMany({
    where: {
      id: send.id,
      status: { in: ["refreshing", "pending", "waiting"] },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
    },
    data: { status: "canceled", finishedAt: new Date() },
  });
  if (!changed.count)
    throw new AppError(
      "Campaign preparation is in progress. Try cancelling again shortly.",
      409,
    );
  return db.campaignSend.findUnique({ where: { id: send.id } });
}

function collectJsonStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value))
    for (const item of value) collectJsonStrings(item, out);
  else if (value && typeof value === "object")
    for (const item of Object.values(value)) collectJsonStrings(item, out);
  return out;
}

export function extractFunraisinMergeFields(...sources: unknown[]): {
  fields: string[];
  fallbacks: Record<string, string>;
} {
  const used = new Set<string>();
  const fallbacksByField = new Map<string, Set<string>>();
  for (const text of collectJsonStrings(sources)) {
    for (const tag of findContactMergeTags(text)) {
      if (!(FUNRAISIN_FIELDS as readonly string[]).includes(tag.field))
        continue;
      used.add(tag.field);
      const set = fallbacksByField.get(tag.field) ?? new Set<string>();
      set.add(effectiveContactMergeTagFallback(tag.field, tag) ?? "");
      fallbacksByField.set(tag.field, set);
    }
  }
  const fields = FUNRAISIN_FIELDS.filter((field) => used.has(field));
  const fallbacks: Record<string, string> = {};
  for (const field of fields) {
    const values = [...(fallbacksByField.get(field) ?? [])];
    if (values.length === 1 && values[0]) fallbacks[field] = values[0];
  }
  return { fields, fallbacks };
}

export async function suppressedEmailsInBatch(
  sendId: string,
  emails: string[],
  serviceNotice: boolean,
): Promise<Set<string>> {
  if (!emails.length) return new Set();
  const rows = serviceNotice
    ? await db.$queryRaw<{ email: string }[]>(Prisma.sql`
        SELECT r.email
        FROM "forcemultiplier"."CampaignRecipient" r
        WHERE r."sendId" = ${sendId}
          AND r.email IN (${Prisma.join(emails)})
          AND (EXISTS (
            SELECT 1 FROM "forcemultiplier"."Person" original
            JOIN "forcemultiplier"."Person" p ON p.id=COALESCE(original."mergedIntoId",original.id)
            WHERE original.id=r."personId" AND p.unavailable
          ) OR EXISTS (
            SELECT 1 FROM "forcemultiplier"."Suppression" s
            WHERE s.email = r.email
              AND s.kind NOT IN ('global_unsubscribe', 'marketing_unsubscribe')
          ))
      `)
    : await db.$queryRaw<{ email: string }[]>(Prisma.sql`
        SELECT r.email
        FROM "forcemultiplier"."CampaignRecipient" r
        JOIN "forcemultiplier"."CampaignSend" send ON send.id=r."sendId"
        WHERE r."sendId" = ${sendId}
          AND r.email IN (${Prisma.join(emails)})
          AND (EXISTS (
            SELECT 1 FROM "forcemultiplier"."Person" original
            JOIN "forcemultiplier"."Person" p ON p.id=COALESCE(original."mergedIntoId",original.id)
            WHERE original.id=r."personId" AND (p.unavailable OR p."optedOut" OR EXISTS (
              SELECT 1 FROM "forcemultiplier"."PersonEmail" pe JOIN "forcemultiplier"."Suppression" s ON s.email=pe.email
              WHERE pe."personId"=p.id AND NOT EXISTS (
                SELECT 1 FROM "forcemultiplier"."MarketingResubscription" consent WHERE consent.email=r.email AND consent.status='completed'
                  AND consent."consentAt">COALESCE(s."occurredAt",s."createdAt") AND consent."createdAt">s."createdAt"
              )
            ))
          ) OR EXISTS (
            SELECT 1 FROM "forcemultiplier"."Suppression" s
            WHERE s.email = r.email
          ) OR EXISTS (
            SELECT 1 FROM "forcemultiplier"."UnsubscribeEvent" u
            WHERE LOWER(u.email) = r.email
              AND NOT EXISTS (
                SELECT 1 FROM "forcemultiplier"."MarketingResubscription" consent
                WHERE consent.email = r.email AND consent.status = 'completed'
                  AND consent."consentAt" > u."optOutAt"
                  AND consent."createdAt" > u."discoveredAt"
              )
          ) OR (send."preferenceCategoryId" IS NOT NULL AND send."preferenceCategoryId" <> '' AND EXISTS (
            SELECT 1 FROM "forcemultiplier"."CategoryPreference" cp
            WHERE cp.email=r.email AND cp."categoryId"=send."preferenceCategoryId" AND NOT cp."optedIn"
          )) OR EXISTS (
            SELECT 1 FROM "forcemultiplier"."CategoryPreference" cp
            WHERE cp.email=r.email AND cp."categoryId"=ANY(send."preferenceExclusionIds") AND cp."optedIn"
          ))
      `);
  return new Set(rows.map((row) => row.email));
}

export async function newlySuppressedCount(sendId: string) {
  const [row] = await db.$queryRaw<{ count: bigint }[]>(Prisma.sql`
    SELECT COUNT(*) AS count
    FROM "forcemultiplier"."CampaignRecipient" r
    JOIN "forcemultiplier"."CampaignSend" send ON send.id=r."sendId"
    WHERE r."sendId" = ${sendId}
      AND (EXISTS (
        SELECT 1 FROM "forcemultiplier"."Person" original
        JOIN "forcemultiplier"."Person" p ON p.id=COALESCE(original."mergedIntoId",original.id)
        WHERE original.id=r."personId" AND (p.unavailable OR p."optedOut" OR EXISTS (
          SELECT 1 FROM "forcemultiplier"."PersonEmail" pe JOIN "forcemultiplier"."Suppression" s ON s.email=pe.email
          WHERE pe."personId"=p.id AND NOT EXISTS (
            SELECT 1 FROM "forcemultiplier"."MarketingResubscription" consent WHERE consent.email=r.email AND consent.status='completed'
              AND consent."consentAt">COALESCE(s."occurredAt",s."createdAt") AND consent."createdAt">s."createdAt"
          )
        ))
      ) OR EXISTS (
        SELECT 1 FROM "forcemultiplier"."Suppression" s
        WHERE s.email = r.email
      ) OR EXISTS (
        SELECT 1 FROM "forcemultiplier"."UnsubscribeEvent" u
        WHERE LOWER(u.email) = r.email
          AND NOT EXISTS (
            SELECT 1 FROM "forcemultiplier"."MarketingResubscription" consent
            WHERE consent.email = r.email AND consent.status = 'completed'
              AND consent."consentAt" > u."optOutAt"
              AND consent."createdAt" > u."discoveredAt"
          )
      ) OR (send."preferenceCategoryId" IS NOT NULL AND send."preferenceCategoryId" <> '' AND EXISTS (
        SELECT 1 FROM "forcemultiplier"."CategoryPreference" cp
        WHERE cp.email=r.email AND cp."categoryId"=send."preferenceCategoryId" AND NOT cp."optedIn"
      )) OR EXISTS (
        SELECT 1 FROM "forcemultiplier"."CategoryPreference" cp
        WHERE cp.email=r.email AND cp."categoryId"=ANY(send."preferenceExclusionIds") AND cp."optedIn"
      ))
  `);
  return Number(row?.count ?? 0);
}

export async function campaignSendStep(id?: string) {
  const send = id
    ? await db.campaignSend.findUnique({ where: { id } })
    : ((await db.campaignSend.findFirst({
        where: {
          id: { not: { startsWith: "bench_" } },
          status: "waiting",
          scheduledAt: { lte: new Date() },
          OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
        },
        orderBy: { scheduledAt: "asc" },
      })) ??
      (await db.campaignSend.findFirst({
        where: {
          id: { not: { startsWith: "bench_" } },
          status: "refreshing",
          AND: [
            {
              OR: [
                { scheduledAt: null },
                { scheduledAt: { lte: new Date(Date.now() + 3 * 3_600_000) } },
              ],
            },
            { OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
          ],
        },
        orderBy: { createdAt: "asc" },
      })) ??
      (await db.campaignSend.findFirst({
        where: {
          id: { not: { startsWith: "bench_" } },
          status: { in: active },
          OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
        },
        orderBy: [{ updatedAt: "asc" }, { createdAt: "asc" }],
      })));
  if (
    !send ||
    (!active.includes(send.status) &&
      !["waiting", "refreshing"].includes(send.status)) ||
    (send.status === "refreshing" &&
      send.scheduledAt &&
      send.scheduledAt.getTime() - Date.now() > 3 * 3_600_000) ||
    (send.status === "waiting" &&
      (!send.scheduledAt || send.scheduledAt > new Date()))
  )
    return send;
  const lease = new Date(Date.now() + SEND_LEASE_MS);
  const acquired = await db.campaignSend.updateMany({
    where: {
      id: send.id,
      status: { in: [...active, "waiting", "refreshing"] },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
    },
    data: { leaseUntil: lease, error: null },
  });
  if (!acquired.count)
    return db.campaignSend.findUnique({ where: { id: send.id } });
  const waitForConsent = async () => {
    const check = async (): Promise<{
      ok: boolean;
      reason: string | null;
      autoSyncable: boolean;
    }> => {
      const consent = await marketingConsentReadiness([
        ...send.includeRunIds,
        ...send.excludeRunIds,
      ]);
      if (!consent.ready)
        return {
          ok: false,
          reason: consent.reason,
          autoSyncable: consent.autoSyncable,
        };
      if (send.status === "waiting" && send.scheduledAt) {
        const sync = await db.salesforceSuppressionSync.findUnique({
          where: { id: "salesforce" },
          select: { cursor: true },
        });
        if (sync?.cursor && sync.cursor >= send.scheduledAt)
          return { ok: true, reason: null, autoSyncable: false };
        return {
          ok: false,
          reason:
            "Waiting for a completed Salesforce opt-out scan covering the planned send time.",
          autoSyncable: true,
        };
      }
      return { ok: true, reason: null, autoSyncable: false };
    };

    let reason: string | null = null;
    let syncing = false;
    try {
      let state = await check();
      if (state.ok) return false;
      if (state.autoSyncable) {
        syncing = true;
        // Automatically advance the Salesforce opt-out sync so users never have to leave the campaign.
        try {
          await runSalesforceSuppressionSync();
        } catch {
          // Leave the sync's own error/lease handling intact and re-check below.
        }
        state = await check();
        if (state.ok) return false;
      }
      reason = state.reason;
    } catch (error) {
      reason = publicError(error).error;
    }
    await db.campaignSend.updateMany({
      where: { id: send.id, leaseUntil: lease },
      data: {
        error: syncing
          ? "Syncing latest Salesforce opt-outs before sending. Sending resumes automatically when complete."
          : `Waiting for consent checks: ${reason} Sending resumes automatically when these checks pass.`,
        // Retry quickly when actively syncing opt-outs; back off longer on hard waits.
        leaseUntil: new Date(Date.now() + (syncing ? 10_000 : 60_000)),
      },
    });
    return true;
  };
  try {
    if (
      !send.serviceNotice &&
      !["waiting", "refreshing"].includes(send.status) &&
      (await waitForConsent())
    )
      return db.campaignSend.findUnique({ where: { id: send.id } });
    if (send.status === "refreshing") {
      const selected = await campaignRuns(
        send.includeAudienceIds,
        send.excludeAudienceIds,
      );
      const audienceIds = [
        ...new Set([...selected.audienceIds, ...selected.exclusionAudienceIds]),
      ];
      const [settings, latestRuns, refreshRuns] = await Promise.all([
        db.workspaceSettings.findUnique({
          where: { id: "workspace" },
          select: { audienceFreshnessDays: true },
        }),
        db.pullRun.findMany({
          where: {
            id: { in: [...selected.includeRunIds, ...selected.excludeRunIds] },
          },
          select: { id: true, audienceId: true, finishedAt: true },
        }),
        db.pullRun.findMany({
          where: { id: { in: send.refreshRunIds } },
          select: { id: true, audienceId: true, status: true, error: true },
        }),
      ]);
      const cutoff =
        (send.scheduledAt ?? new Date()).getTime() -
        (settings?.audienceFreshnessDays ?? 3) * 86_400_000;
      let pulling = false;
      for (const audienceId of audienceIds) {
        const requested = refreshRuns.find(
          (run) => run.audienceId === audienceId,
        );
        if (requested) {
          if (requested.status === "paused")
            throw new AppError(
              `Audience refresh stopped: ${requested.error || "resume the pull and try again"}.`,
              409,
            );
          if (requested.status !== "completed") pulling = true;
          continue;
        }
        const latest = latestRuns.find((run) => run.audienceId === audienceId);
        if (
          send.refreshBeforeSend ||
          !latest?.finishedAt ||
          latest.finishedAt.getTime() < cutoff
        ) {
          if (!process.env.CRON_SECRET)
            throw new AppError(
              "Configure the scheduled worker before refreshing campaign audiences.",
              503,
            );
          const run = await startPull(audienceId, true);
          await db.campaignSend.updateMany({
            where: { id: send.id, leaseUntil: lease },
            data: {
              refreshRunIds: { push: run.id },
              error:
                "Refreshing selected audiences from their sources before sending.",
              leaseUntil: null,
            },
          });
          return db.campaignSend.findUnique({ where: { id: send.id } });
        }
      }
      if (pulling) {
        await db.campaignSend.updateMany({
          where: { id: send.id, leaseUntil: lease },
          data: {
            error:
              "Refreshing selected audiences from their sources before sending.",
            leaseUntil: new Date(Date.now() + 60_000),
          },
        });
        return db.campaignSend.findUnique({ where: { id: send.id } });
      }
      const latest = await campaignRuns(
        send.includeAudienceIds,
        send.excludeAudienceIds,
      );
      await validateExclusionRules(
        send.exclusionRules as unknown as QueryGroup,
        latest.includeRunIds,
      );
      await db.campaignSend.updateMany({
        where: { id: send.id, leaseUntil: lease, status: "refreshing" },
        data: {
          includeRunIds: latest.includeRunIds,
          excludeRunIds: latest.excludeRunIds,
          excludeAudienceIds: latest.exclusionAudienceIds,
          status: "pending",
          error: null,
          leaseUntil: null,
        },
      });
      return db.campaignSend.findUnique({ where: { id: send.id } });
    }
    if (send.status === "pending") {
      const rendered = await renderCampaignHtml(
        send.content as unknown as TemplateContent,
        send.footerContent === null
          ? null
          : normalizeFooterContent(send.footerContent),
      );
      const prepared = prepareMailgunHtml(rendered, {
        serviceNotice: send.serviceNotice,
      });
      const instrumented = instrumentCampaignHtml(
        prepared.html,
        send.id,
        "%recipient.tracking_id%",
      );
      await persistCampaignLinks(send.id, instrumented.links);

      const rows = await recipientRows(
        send.includeRunIds,
        send.excludeRunIds,
        send.manualExclusions,
        send.exclusionRules as unknown as QueryGroup,
        undefined,
        send.serviceNotice ? null : send.preferenceCategoryId,
        send.serviceNotice ? [] : send.preferenceExclusionIds,
      );
      const counts = summary(rows, send.serviceNotice);
      if (!counts.recipients)
        throw new AppError("No recipients remain after exclusions.", 409);
      const eligible = rows.filter((row) =>
        recipientIsEligible(row, send.serviceNotice),
      );
      for (let offset = 0; offset < eligible.length; offset += 5000)
        await db.campaignRecipient.createMany({
          data: eligible.slice(offset, offset + 5000).map((row) => ({
            sendId: send.id,
            email: row.email,
            name: row.name,
            salesforceId: row.salesforceId,
            personId: row.personId,
            trackingKey: recipientTrackingKey(row.email),
            data: (row.data ?? {}) as Prisma.InputJsonValue,
          })),
          skipDuplicates: true,
        });
      const nextStatus =
        send.scheduledAt && send.scheduledAt > new Date()
          ? "waiting"
          : "sending";
      return db.campaignSend.update({
        where: { id: send.id },
        data: {
          status: nextStatus,
          counts: counts as unknown as Prisma.InputJsonValue,
          leaseUntil: null,
        },
      });
    }
    if (send.status === "waiting") {
      if (!send.serviceNotice && (await waitForConsent()))
        return db.campaignSend.findUnique({ where: { id: send.id } });
      const runIds = [
        ...new Set([...send.includeRunIds, ...send.excludeRunIds]),
      ];
      const [settings, runs] = await Promise.all([
        db.workspaceSettings.findUnique({
          where: { id: "workspace" },
          select: { audienceFreshnessDays: true },
        }),
        db.pullRun.findMany({
          where: { id: { in: runIds } },
          select: { id: true, finishedAt: true },
        }),
      ]);
      const cutoff =
        Date.now() - (settings?.audienceFreshnessDays ?? 3) * 86_400_000;
      if (
        runs.length !== runIds.length ||
        runs.some((run) => !run.finishedAt || run.finishedAt.getTime() < cutoff)
      ) {
        await db.campaignSend.updateMany({
          where: { id: send.id, leaseUntil: lease },
          data: {
            status: "failed",
            error:
              "Audience snapshots became stale before submission. Nothing was sent; create a new campaign to rebuild recipients.",
            leaseUntil: null,
            finishedAt: new Date(),
          },
        });
        return db.campaignSend.findUnique({ where: { id: send.id } });
      }
      await db.campaignSend.updateMany({
        where: { id: send.id, leaseUntil: lease, status: "waiting" },
        data: { status: "sending", error: null, leaseUntil: null },
      });
      return db.campaignSend.findUnique({ where: { id: send.id } });
    }

    // status === "sending": dispatch up to 4 concurrent Mailgun batches of 1,000 recipients within a 180s budget.
    const mailgun = await mailgunStatus();
    const sendingDomain = resolveMailgunSendingDomain(
      send.fromEmail,
      send.serviceNotice ? "service" : "marketing",
      mailgun.domains,
    );
    if (!sendingDomain)
      throw new AppError(
        "The From email must align with a verified Mailgun sending domain.",
        409,
      );
    const rendered = await renderCampaignHtml(
      send.content as unknown as TemplateContent,
      send.footerContent === null
        ? null
        : normalizeFooterContent(send.footerContent),
    );
    const prepared = prepareMailgunHtml(rendered, {
      serviceNotice: send.serviceNotice,
    });
    const instrumented = instrumentCampaignHtml(
      prepared.html,
      send.id,
      "%recipient.tracking_id%",
    );
    await persistCampaignLinks(send.id, instrumented.links);

    const deadline = Date.now() + SEND_LOOP_BUDGET_MS;
    const headers: Record<string, string> | undefined = send.serviceNotice
      ? undefined
      : {
          "List-Unsubscribe": "<%recipient.one_click_unsubscribe_url%>",
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        };
    const tags = [
      send.serviceNotice ? "service-notice" : "marketing",
      `send:${send.id}`,
    ];

    while (Date.now() < deadline) {
      const selected = await db.campaignRecipient.findMany({
        where: { sendId: send.id, status: "selected" },
        orderBy: { email: "asc" },
        take: MAILGUN_BATCH_SIZE * MAILGUN_BATCH_CONCURRENCY,
      });
      if (!selected.length) {
        await db.$transaction([
          db.campaign.update({
            where: { id: send.campaignId },
            data: { status: "sent" },
          }),
          db.campaignSend.update({
            where: { id: send.id },
            data: {
              status: "sent",
              error: null,
              finishedAt: new Date(),
              leaseUntil: null,
            },
          }),
        ]);
        return db.campaignSend.findUnique({ where: { id: send.id } });
      }
      const blocked = await suppressedEmailsInBatch(
        send.id,
        selected.map((recipient) => recipient.email),
        send.serviceNotice,
      );
      if (blocked.size) {
        await db.campaignRecipient.updateMany({
          where: {
            sendId: send.id,
            email: { in: [...blocked] },
            status: "selected",
          },
          data: { status: "suppressed" },
        });
      }
      const deliverable = selected.filter(
        (recipient) => !blocked.has(recipient.email),
      );
      if (!deliverable.length) continue;

      if (
        send.id.startsWith("bench_") &&
        !mailgunApiBase().startsWith("http://127.0.0.1:")
      )
        throw new AppError(
          "Refusing to send a benchmark campaign outside a loopback mock server.",
          409,
        );

      const batches = Array.from(
        { length: Math.ceil(deliverable.length / MAILGUN_BATCH_SIZE) },
        (_, i) =>
          deliverable.slice(
            i * MAILGUN_BATCH_SIZE,
            (i + 1) * MAILGUN_BATCH_SIZE,
          ),
      );

      const outcomes = await Promise.allSettled(
        batches.map(async (batch) => {
          const result = await sendMailgunBatch({
            domain: sendingDomain,
            from: `${send.fromName} <${send.fromEmail}>`,
            subject: send.subject,
            html: instrumented.html,
            replyTo: send.replyToEmail,
            headers,
            variables: { send_id: send.id },
            tags,
            recipients: batch.map((recipient) => ({
              email: recipient.email,
              variables: buildMailgunRecipientVariables(
                recipient,
                prepared.slots,
                send.id,
                send.serviceNotice,
              ),
            })),
          });
          await db.campaignRecipient.updateMany({
            where: {
              sendId: send.id,
              email: { in: batch.map((recipient) => recipient.email) },
              status: "selected",
            },
            data: {
              status: "submitted",
              providerEmailId: result.id,
            },
          });
        }),
      );

      const failures = outcomes
        .filter(
          (outcome): outcome is PromiseRejectedResult =>
            outcome.status === "rejected",
        )
        .map((outcome) => outcome.reason);
      if (failures.length) {
        const fatal = failures.find(
          (error) =>
            !(error instanceof MailgunRateLimitError) && !transientError(error),
        );
        if (fatal) throw fatal;
        const retrySeconds = failures.reduce<number | null>((max, error) => {
          if (
            error instanceof MailgunRateLimitError &&
            error.retryAfterSeconds !== null
          ) {
            return max === null
              ? error.retryAfterSeconds
              : Math.max(max, error.retryAfterSeconds);
          }
          return max;
        }, null);
        const retryMs =
          retrySeconds !== null
            ? Math.min(300, Math.max(5, retrySeconds)) * 1000
            : 30_000;
        await db.campaignSend.updateMany({
          where: { id: send.id, leaseUntil: lease },
          data: {
            error:
              "Temporary Mailgun or network issue. Retrying remaining batches automatically.",
            leaseUntil: new Date(Date.now() + retryMs),
          },
        });
        return db.campaignSend.findUnique({ where: { id: send.id } });
      }
    }

    await db.campaignSend.updateMany({
      where: { id: send.id, leaseUntil: lease },
      data: { leaseUntil: null },
    });
    return db.campaignSend.findUnique({ where: { id: send.id } });
  } catch (error) {
    await db.campaignSend.updateMany({
      where: { id: send.id, leaseUntil: lease },
      data: {
        status: send.status === "sending" ? "review" : "failed",
        error: publicError(error).error,
        leaseUntil: null,
        finishedAt: new Date(),
      },
    });
    throw error;
  }
}
