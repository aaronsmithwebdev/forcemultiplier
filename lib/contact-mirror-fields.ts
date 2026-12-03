export const CORE_CONTACT_FIELDS = [
  "Id",
  "Email",
  "FirstName",
  "LastName",
  "HasOptedOutOfEmail",
  "SystemModstamp",
];

const SCALAR_TYPES = new Set([
  "string",
  "email",
  "phone",
  "url",
  "picklist",
  "multipicklist",
  "combobox",
  "boolean",
  "int",
  "double",
  "currency",
  "percent",
  "date",
  "datetime",
  "time",
  "id",
  "reference",
]);

// ponytail: Less common deterministic functions need review; extend this list after verifying their change semantics.
const PURE_FUNCTIONS = new Set([
  "ABS",
  "AND",
  "BEGINS",
  "BLANKVALUE",
  "BR",
  "CASE",
  "CASESAFEID",
  "CEILING",
  "CONTAINS",
  "DATE",
  "DATEVALUE",
  "DAY",
  "FIND",
  "FLOOR",
  "HYPERLINK",
  "IF",
  "ISBLANK",
  "ISPICKVAL",
  "LEFT",
  "LEN",
  "LOWER",
  "MAX",
  "MID",
  "MIN",
  "MOD",
  "MONTH",
  "NOT",
  "NULLVALUE",
  "OR",
  "REGEX",
  "RIGHT",
  "ROUND",
  "SUBSTITUTE",
  "TEXT",
  "TRIM",
  "UPPER",
  "VALUE",
  "YEAR",
]);
const VOLATILE_FUNCTIONS = new Set(["TODAY", "NOW", "TIMENOW"]);

export type ContactField = {
  name: string;
  type: string;
  calculated?: boolean;
  calculatedFormula?: string | null;
  filterable?: boolean;
};

function formulaDependencies(formula: string, fields: ContactField[]) {
  // Ignore quoted text and comments; neither contains field references.
  let expression = "";
  for (let i = 0; i < formula.length; i++) {
    const char = formula[i];
    if (char === '"' || char === "'") {
      const quote = char;
      i++;
      while (i < formula.length && formula[i] !== quote) {
        if (formula[i] === "\\") i++;
        i++;
      }
      if (i >= formula.length) throw new Error("Formula syntax needs review");
      expression += " ";
    } else if (char === "/" && formula[i + 1] === "*") {
      i = formula.indexOf("*/", i + 2);
      if (i < 0) throw new Error("Formula syntax needs review");
      i++;
      expression += " ";
    } else expression += char;
  }
  if (/[^A-Za-z0-9_\s+\-*/%&|=<>!(),.]/.test(expression))
    throw new Error("Formula syntax needs review");
  if (/\b[A-Za-z_][A-Za-z0-9_]*\s*\./.test(expression))
    throw new Error("Formula reads a related record");
  const byName = new Map(
    fields.map((field) => [field.name.toUpperCase(), field]),
  );
  const dependencies = new Set<ContactField>();
  for (const match of expression.matchAll(/\b[A-Za-z_][A-Za-z0-9_]*\b/g)) {
    const name = match[0].toUpperCase();
    if (/^\s*\(/.test(expression.slice(match.index! + match[0].length))) {
      if (VOLATILE_FUNCTIONS.has(name))
        throw new Error(
          `Formula function ${match[0]} changes without a Contact update`,
        );
      if (!PURE_FUNCTIONS.has(name))
        throw new Error(`Formula function ${match[0]} needs review`);
    } else if (!["TRUE", "FALSE", "NULL"].includes(name)) {
      const dependency = byName.get(name);
      if (!dependency)
        throw new Error(`Formula reference ${match[0]} needs review`);
      dependencies.add(dependency);
    }
  }
  return [...dependencies];
}

function inspectFormula(
  field: ContactField,
  fields: ContactField[],
  definitions: Record<string, string>,
  visiting = new Set<string>(),
) {
  if (!field.calculated) return;
  if (visiting.has(field.name)) throw new Error("Formula dependency cycle");
  if (
    typeof field.calculatedFormula !== "string" ||
    !field.calculatedFormula.trim()
  )
    throw new Error("Formula definition is unavailable");
  if (definitions[field.name] === field.calculatedFormula) return;
  visiting.add(field.name);
  for (const dependency of formulaDependencies(field.calculatedFormula, fields))
    inspectFormula(dependency, fields, definitions, visiting);
  visiting.delete(field.name);
  definitions[field.name] = field.calculatedFormula;
}

export function mirrorFieldReason(
  field: ContactField,
  fields: ContactField[] = [],
): string | null {
  if (CORE_CONTACT_FIELDS.includes(field.name)) return "Always included";
  if (field.type === "textarea") return "Long text is not mirrored";
  if (field.type === "encryptedstring")
    return "Encrypted fields are not mirrored";
  if (["address", "location"].includes(field.type))
    return "Choose individual component fields";
  if (!SCALAR_TYPES.has(field.type)) return "This field type is not mirrored";
  if (field.calculated) {
    try {
      inspectFormula(field, fields, {});
    } catch (error) {
      return (error as Error).message;
    }
  }
  return null;
}

export function mirrorFieldAllowed(
  field: ContactField,
  fields: ContactField[] = [],
) {
  return mirrorFieldReason(field, fields) === null;
}

export function mirrorExclusionFieldAllowed(
  field: ContactField,
  fields: ContactField[] = [],
) {
  return (
    field.filterable !== false &&
    (CORE_CONTACT_FIELDS.includes(field.name) ||
      mirrorFieldAllowed(field, fields))
  );
}

export function mirrorFormulaDefinitions(
  names: string[],
  fields: ContactField[],
) {
  const definitions: Record<string, string> = {};
  for (const name of names) {
    const field = fields.find((item) => item.name === name);
    if (!field) throw new Error(`Contact field ${name} is unavailable`);
    const reason = mirrorFieldReason(field, fields);
    if (reason && reason !== "Always included")
      throw new Error(`Contact field ${name}: ${reason}`);
    inspectFormula(field, fields, definitions);
  }
  return Object.fromEntries(
    Object.entries(definitions).sort(([a], [b]) => a.localeCompare(b)),
  );
}
