import { Prisma } from "@prisma/client";
import type { QueryFilter, QueryGroup } from "../query-builder";

const NUMERIC_TYPES = new Set(["currency", "double", "int", "long", "percent"]);
const SAFE_FIELD_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

export type MirrorContactRecord = {
  email?: string | null;
  normalizedEmail?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  optedOut?: boolean | null;
  extraFields?: Record<string, unknown> | null;
};

function mirrorColumnSql(field: string, alias: string): Prisma.Sql {
  if (!SAFE_FIELD_RE.test(field)) {
    throw new Error(`Invalid Contact field "${field}".`);
  }
  const a = Prisma.raw(alias);
  switch (field) {
    case "Email":
      return Prisma.sql`${a}."email"`;
    case "FirstName":
      return Prisma.sql`${a}."firstName"`;
    case "LastName":
      return Prisma.sql`${a}."lastName"`;
    case "HasOptedOutOfEmail":
      return Prisma.sql`(${a}."optedOut")::text`;
    default:
      return Prisma.sql`(${a}."extraFields" ->> ${field})`;
  }
}

function mirrorFilterSql(filter: QueryFilter, alias: string): Prisma.Sql {
  const field = mirrorColumnSql(filter.field, alias);
  const value = filter.value.trim();
  const op = filter.operator;

  if (op === "is_null") {
    return Prisma.sql`(${field} IS NULL OR BTRIM(${field}) = '')`;
  }
  if (op === "not_null") {
    return Prisma.sql`(${field} IS NOT NULL AND BTRIM(${field}) <> '')`;
  }

  if (
    [
      "contains",
      "not_contains",
      "starts",
      "not_starts",
      "ends",
      "not_ends",
    ].includes(op)
  ) {
    const escaped = value.replace(/[\\%_]/g, "\\$&");
    const prefix = ["contains", "not_contains", "ends", "not_ends"].includes(op)
      ? "%"
      : "";
    const suffix = [
      "contains",
      "not_contains",
      "starts",
      "not_starts",
    ].includes(op)
      ? "%"
      : "";
    const match = Prisma.sql`COALESCE(${field}, '') ILIKE ${`${prefix}${escaped}${suffix}`} ESCAPE '\\'`;
    return op.startsWith("not_") ? Prisma.sql`NOT (${match})` : match;
  }

  if (op === "includes" || op === "excludes") {
    const inc = Prisma.sql`LOWER(${value}) = ANY(string_to_array(LOWER(COALESCE(${field}, '')), ';'))`;
    return op === "includes" ? inc : Prisma.sql`NOT (${inc})`;
  }

  if (filter.type === "boolean" || filter.field === "HasOptedOutOfEmail") {
    const expected = value.toLowerCase() === "true" ? "true" : "false";
    const eq = Prisma.sql`LOWER(COALESCE(${field}, 'false')) = ${expected}`;
    return op === "neq" ? Prisma.sql`NOT (${eq})` : eq;
  }

  if (NUMERIC_TYPES.has(filter.type)) {
    const numeric = Prisma.sql`CASE WHEN ${field} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${field})::numeric END`;
    const expected = Number(value);
    if (op === "eq") return Prisma.sql`${numeric} = ${expected}`;
    if (op === "neq")
      return Prisma.sql`(${numeric} IS NULL OR ${numeric} != ${expected})`;
    if (op === "gt") return Prisma.sql`${numeric} > ${expected}`;
    if (op === "gte") return Prisma.sql`${numeric} >= ${expected}`;
    if (op === "lt") return Prisma.sql`${numeric} < ${expected}`;
    return Prisma.sql`${numeric} <= ${expected}`;
  }

  if (filter.type === "date" || filter.type === "datetime") {
    const normalized =
      filter.type === "date"
        ? Prisma.sql`LEFT(${field}, 10)`
        : Prisma.sql`${field}`;
    const target = filter.type === "date" ? value.slice(0, 10) : value;
    if (op === "eq") return Prisma.sql`${normalized} = ${target}`;
    if (op === "neq")
      return Prisma.sql`(${normalized} IS NULL OR ${normalized} != ${target})`;
    if (op === "gt") return Prisma.sql`${normalized} > ${target}`;
    if (op === "gte") return Prisma.sql`${normalized} >= ${target}`;
    if (op === "lt") return Prisma.sql`${normalized} < ${target}`;
    return Prisma.sql`${normalized} <= ${target}`;
  }

  if (op === "neq") {
    return Prisma.sql`LOWER(COALESCE(${field}, '')) != LOWER(${value})`;
  }
  return Prisma.sql`LOWER(COALESCE(${field}, '')) = LOWER(${value})`;
}

/**
 * Compiles a QueryGroup into a parameterized Postgres SQL boolean expression
 * evaluated against a `ContactMirror` row aliased as `alias`.
 * Returns `null` when the group has no items.
 */
export function contactMirrorRuleSql(
  group: QueryGroup,
  alias = "c",
): Prisma.Sql | null {
  if (!group?.items?.length) return null;
  const parts: Prisma.Sql[] = [];
  for (const item of group.items) {
    if ("items" in item) {
      const nested = contactMirrorRuleSql(item, alias);
      if (nested) parts.push(nested);
    } else {
      parts.push(mirrorFilterSql(item, alias));
    }
  }
  if (!parts.length) return null;
  const joiner = group.conjunction === "OR" ? " OR " : " AND ";
  return Prisma.sql`(${Prisma.join(parts, joiner)})`;
}

function readMirrorField(
  row: MirrorContactRecord,
  field: string,
): string | null {
  let raw: unknown;
  switch (field) {
    case "Email":
      raw = row.email ?? row.normalizedEmail ?? null;
      break;
    case "FirstName":
      raw = row.firstName ?? null;
      break;
    case "LastName":
      raw = row.lastName ?? null;
      break;
    case "HasOptedOutOfEmail":
      raw = row.optedOut ?? false;
      break;
    default:
      raw = row.extraFields?.[field] ?? null;
  }
  if (raw === null || raw === undefined) return null;
  return String(raw);
}

function evaluateFilter(
  row: MirrorContactRecord,
  filter: QueryFilter,
): boolean {
  const raw = readMirrorField(row, filter.field);
  const value = filter.value.trim();
  const op = filter.operator;

  if (op === "is_null") return raw === null || raw.trim() === "";
  if (op === "not_null") return raw !== null && raw.trim() !== "";

  const text = raw ?? "";
  const lower = text.toLowerCase();
  const targetLower = value.toLowerCase();

  if (op === "contains") return lower.includes(targetLower);
  if (op === "not_contains") return !lower.includes(targetLower);
  if (op === "starts") return lower.startsWith(targetLower);
  if (op === "not_starts") return !lower.startsWith(targetLower);
  if (op === "ends") return lower.endsWith(targetLower);
  if (op === "not_ends") return !lower.endsWith(targetLower);

  if (op === "includes" || op === "excludes") {
    const tokens = lower.split(";").map((s) => s.trim());
    const has = tokens.includes(targetLower);
    return op === "includes" ? has : !has;
  }

  if (filter.type === "boolean" || filter.field === "HasOptedOutOfEmail") {
    const actual = lower === "true";
    const expected = targetLower === "true";
    return op === "neq" ? actual !== expected : actual === expected;
  }

  if (NUMERIC_TYPES.has(filter.type)) {
    const num = /^-?[0-9]+(\.[0-9]+)?$/.test(text.trim())
      ? Number(text.trim())
      : NaN;
    const expected = Number(value);
    if (Number.isNaN(num)) return op === "neq";
    if (op === "eq") return num === expected;
    if (op === "neq") return num !== expected;
    if (op === "gt") return num > expected;
    if (op === "gte") return num >= expected;
    if (op === "lt") return num < expected;
    if (op === "lte") return num <= expected;
    return false;
  }

  if (filter.type === "date" || filter.type === "datetime") {
    const actual = filter.type === "date" ? text.slice(0, 10) : text;
    const target = filter.type === "date" ? value.slice(0, 10) : value;
    if (!actual) return op === "neq";
    if (op === "eq") return actual === target;
    if (op === "neq") return actual !== target;
    if (op === "gt") return actual > target;
    if (op === "gte") return actual >= target;
    if (op === "lt") return actual < target;
    if (op === "lte") return actual <= target;
    return false;
  }

  if (op === "neq") return lower !== targetLower;
  return lower === targetLower;
}

export function evaluateContactMirrorRules(
  row: MirrorContactRecord,
  group: QueryGroup,
): boolean {
  if (!group?.items?.length) return false;
  const results = group.items.map((item) =>
    "items" in item
      ? evaluateContactMirrorRules(row, item)
      : evaluateFilter(row, item),
  );
  return group.conjunction === "OR"
    ? results.some(Boolean)
    : results.every(Boolean);
}
