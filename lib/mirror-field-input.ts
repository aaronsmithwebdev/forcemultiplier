import { csvRows } from "./csv-rows";
export type FieldBackfill = { id: string; types: Record<string, string> };

export function contactId(value: string) {
  if (!/^003[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/.test(value))
    throw new Error("Expected a 15- or 18-character Salesforce Contact Id.");
  if (value.length === 18) return value;
  let suffix = "";
  for (let i = 0; i < 15; i += 5) {
    let bits = 0;
    for (let j = 0; j < 5; j++) if (/[A-Z]/.test(value[i + j])) bits |= 1 << j;
    suffix += "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345"[bits];
  }
  return value + suffix;
}
export function csvFieldValue(raw: string, type: string) {
  if (raw === "") return null;
  if (raw.length > 4096 || raw.includes("\0"))
    throw new Error("Invalid field value.");
  if (type === "boolean") {
    if (!/^(true|false)$/i.test(raw))
      throw new Error("Expected TRUE or FALSE.");
    return raw.toLowerCase() === "true";
  }
  if (["int", "double", "currency", "percent"].includes(type)) {
    const n = Number(raw);
    if (
      !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ||
      !Number.isFinite(n) ||
      (type === "int" && !Number.isSafeInteger(n))
    )
      throw new Error("Invalid number.");
    return n;
  }
  if (
    type === "date" &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(raw) ||
      !Number.isFinite(Date.parse(raw)) ||
      new Date(raw).toISOString().slice(0, 10) !== raw)
  )
    throw new Error("Expected a date in YYYY-MM-DD format.");
  if (type === "datetime" && !Number.isFinite(Date.parse(raw)))
    throw new Error("Invalid date and time.");
  return raw;
}
export function* mirrorCsvBatches(text: string, types: Record<string, string>) {
  const fields = Object.keys(types);
  const rows = csvRows(text);
  const headers =
    (rows.next().value as string[] | undefined)?.map((h) =>
      h.trim().toLowerCase(),
    ) ?? [];
  const columns = ["Id", ...fields].map((f) =>
    headers.indexOf(f.toLowerCase()),
  );
  if (columns.includes(-1) || new Set(headers).size !== headers.length)
    throw new Error(
      "CSV headers must include Id and each selected field API name exactly once.",
    );
  const seen = new Set<string>();
  let batch: string[][] = [],
    size = 0,
    line = 1;
  for (const row of rows) {
    line++;
    try {
      if (row.length !== headers.length)
        throw new Error("Unexpected column count.");
      const cells = columns.map((i) => row[i]);
      cells[0] = contactId(cells[0].trim());
      if (seen.has(cells[0])) throw new Error("Duplicate Contact Id.");
      seen.add(cells[0]);
      fields.forEach((f, i) => csvFieldValue(cells[i + 1], types[f]));
      const length = JSON.stringify(cells).length;
      if (batch.length && (batch.length >= 2000 || size + length > 500000)) {
        yield batch;
        batch = [];
        size = 0;
      }
      batch.push(cells);
      size += length + 1;
    } catch (error) {
      throw new Error(`CSV row ${line}: ${(error as Error).message}`);
    }
  }
  if (!seen.size) throw new Error("The CSV has no Contact rows.");
  if (batch.length) yield batch;
}
