import type { MergeTag } from "@templatical/types";

export const FUNRAISIN_FIELDS = [
  "FunraisinEventName",
  "FunraisinUsername",
  "FunraisinEventKey",
  "FunraisinFundraisingUrl",
  "FunraisinDateOfBirth",
  "FunraisinDonationCount",
  "FunraisinDonationTotal",
  "FunraisinLastDonatedAt",
  "FunraisinLastDonatedToName",
] as const;

export const DEFAULT_CONTACT_MERGE_TAG_FALLBACKS: Readonly<
  Record<string, string>
> = {
  FirstName: "there",
};

export const DELIVERY_MERGE_FIELDS = new Set<string>([
  "FirstName",
  "LastName",
  "Email",
  ...FUNRAISIN_FIELDS,
]);

export const CONTACT_MERGE_TAG_PATTERN =
  /(?<!\{)\{\{(?!\{)\s*contact\.([A-Za-z0-9_.]+)(?:\s*\|([^}]*))?\s*\}\}(?!\})/g;

export type ParsedContactMergeTag = {
  raw: string;
  field: string;
  hasFallback: boolean;
  fallback: string | undefined;
  invalidReason?: string;
};

function decodeBasicHtmlEntities(value: string) {
  return value
    .replace(/&quot;|&#34;|&#x22;/gi, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&lt;|&#60;|&#x3c;/gi, "<")
    .replace(/&gt;|&#62;|&#x3e;/gi, ">")
    .replace(/&nbsp;|&#160;|&#xa0;/gi, " ")
    .replace(/&amp;|&#38;|&#x26;/gi, "&");
}

export function validateMergeTagFallback(fallback: string): string | null {
  if (/[\r\n]/.test(fallback))
    return "Merge tag fallback text must be on a single line.";
  if (/[{}|]/.test(fallback))
    return "Merge tag fallback text cannot contain '{', '}', or '|'.";
  if (fallback.length > 80)
    return "Merge tag fallback text must be 80 characters or fewer.";
  return null;
}

export function parseMergeTagFallback(rawFallback: string | undefined): {
  hasFallback: boolean;
  fallback: string | undefined;
  invalidReason?: string;
} {
  if (rawFallback === undefined)
    return { hasFallback: false, fallback: undefined };
  let value = decodeBasicHtmlEntities(rawFallback).trim();
  if (/^default\s*:/i.test(value)) {
    const arg = value.replace(/^default\s*:/i, "").trim();
    if (
      arg.length >= 2 &&
      ((arg.startsWith('"') && arg.endsWith('"')) ||
        (arg.startsWith("'") && arg.endsWith("'")))
    ) {
      value = arg.slice(1, -1);
    } else {
      value = arg;
    }
  }
  const invalidReason = validateMergeTagFallback(value) ?? undefined;
  return { hasFallback: true, fallback: value, invalidReason };
}

export function parseContactMergeTag(
  token: string,
): ParsedContactMergeTag | null {
  const match =
    /^\{\{\s*contact\.([A-Za-z0-9_.]+)(?:\s*\|([^}]*))?\s*\}\}$/.exec(
      token.trim(),
    );
  if (!match) return null;
  const parsed = parseMergeTagFallback(match[2]);
  return {
    raw: token,
    field: match[1]!,
    ...parsed,
  };
}

export function findContactMergeTags(text: string): ParsedContactMergeTag[] {
  const tags: ParsedContactMergeTag[] = [];
  for (const match of text.matchAll(CONTACT_MERGE_TAG_PATTERN)) {
    const parsed = parseMergeTagFallback(match[2]);
    tags.push({
      raw: match[0],
      field: match[1]!,
      ...parsed,
    });
  }
  return tags;
}

export function effectiveContactMergeTagFallback(
  field: string,
  parsed: Pick<ParsedContactMergeTag, "hasFallback" | "fallback">,
): string | undefined {
  if (parsed.hasFallback) return parsed.fallback;
  return DEFAULT_CONTACT_MERGE_TAG_FALLBACKS[field];
}

export function formatContactMergeTag(field: string, fallback?: string) {
  if (fallback === undefined) return `{{contact.${field}}}`;
  const trimmed = fallback.trim();
  return trimmed ? `{{contact.${field}|${trimmed}}}` : `{{contact.${field}}}`;
}

const CONSTANT_CONTACT_TAG_SCAN =
  /\[\[\s*(?:IF\s+[A-Za-z_][A-Za-z0-9_.]*[^\]]*|ELSE|ENDIF|[A-Za-z_][A-Za-z0-9_.]*(?:\s+OR\s+(?:"[^"]*"|'[^']*'))?)\s*\]\]/gi;

export function findConstantContactMergeTags(text: string): string[] {
  return [
    ...new Set([...text.matchAll(CONSTANT_CONTACT_TAG_SCAN)].map((m) => m[0])),
  ];
}

export function mergeTagCatalog(fields: unknown[]): MergeTag[] {
  const paths = [
    ...new Set(
      fields.filter(
        (field): field is string =>
          typeof field === "string" && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(field),
      ),
    ),
  ];
  const samples: Record<string, string> = {
    FirstName: "Ada",
    LastName: "Lovelace",
    Email: "ada@example.org",
  };
  return [
    ...paths.map((path) => ({
      label: path
        .split(".")
        .map((part) =>
          part
            .replace(/__c$/, "")
            .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
            .replaceAll("_", " "),
        )
        .join(" › "),
      value: `{{contact.${path}}}`,
      group: (FUNRAISIN_FIELDS as readonly string[]).includes(path)
        ? "Funraisin fields"
        : path.includes(".")
          ? "Related Salesforce fields"
          : "Contact fields",
      description: `${path.startsWith("Funraisin") ? "Funraisin" : "Salesforce"} ${path}`,
      ...(samples[path] ? { sample: samples[path] } : {}),
    })),
    {
      label: "Unsubscribe URL",
      value: "{{unsubscribe_url}}",
      group: "Delivery",
      description: "Required opt-out link for marketing email.",
    },
  ];
}
