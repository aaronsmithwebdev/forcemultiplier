import { mirrorCsvBatches } from "../lib/mirror-field-input";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Prisma } from "@prisma/client";
import { db } from "../lib/db";
import { encrypt } from "../lib/security";
import {
  mirrorFieldAllowed,
  mirrorFieldReason,
  mirrorFormulaDefinitions,
} from "../lib/contact-mirror-fields";
import {
  contactMirrorState,
  importMirrorFields,
  mirrorContactRow,
  runContactMirrorStep,
  setContactMirrorEnabled,
  setContactMirrorExclusions,
  setContactMirrorFields,
} from "../lib/contact-mirror";

function mock(t: TestContext, target: any, name: string, value: any) {
  const original = target[name];
  target[name] = value;
  t.after(() => {
    target[name] = original;
  });
}

test("Contact mirror checkpoints complete pages and covers changes and deletions", async (t) => {
  const oldKey = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  t.after(() => {
    process.env.APP_ENCRYPTION_KEY = oldKey;
  });
  const now = Date.now();
  let clock = now;
  mock(t, Date, "now", () => clock);
  const id1 = "003000000000000001";
  const id2 = "003000000000000002";
  const record = (Id: string) => ({
    Id,
    Email: `${Id}@example.org`,
    FirstName: "Test",
    LastName: "Contact",
    HasOptedOutOfEmail: false,
    SystemModstamp: new Date(now - 5 * 60_000).toISOString(),
    Region__c: "South",
  });
  const futureRecord = {
    ...record(id2),
    SystemModstamp: new Date(
      Math.floor((now - 60_000) / 60_000) * 60_000,
    ).toISOString(),
  };
  const sync: any = {
    id: "salesforce",
    enabled: true,
    orgId: "org-1",
    fields: ["Region__c"],
    formulaDefinitions: {},
    exclusions: { conjunction: "AND", items: [] },
    phase: "bootstrap",
    cursor: null,
    deletedThrough: null,
    scanUntil: null,
    queryCursor: null,
    scanId: null,
    processed: 0,
    total: 0,
    leaseUntil: null,
    dueAt: new Date(0),
    error: null,
  };
  const queries: string[] = [];
  const writes: any[] = [];
  const warnings: any[][] = [];
  mock(t, console, "warn", (...args: any[]) => warnings.push(args));
  let failPage = true;
  let deletionFeedBehind = false;
  let failExclusionPage = false;
  let connectedOrg = "org-1";
  mock(t, db.connection, "findUnique", async () => ({
    provider: "salesforce",
    externalId: connectedOrg,
    version: 1,
    instanceUrl: "https://org.my.salesforce.com",
    tokens: encrypt(
      JSON.stringify({ accessToken: "test", refreshToken: "test" }),
    ),
    expiresAt: new Date(now + 3600_000),
  }));
  mock(t, db.contactMirrorSync, "findUniqueOrThrow", async () => ({ ...sync }));
  mock(t, db.contactMirrorSync, "findUnique", async () => ({ ...sync }));
  mock(t, db.contactMirrorSync, "update", async ({ data }: any) => {
    Object.assign(sync, data);
    return { ...sync };
  });
  mock(t, db.contactMirrorSync, "updateMany", async ({ where, data }: any) => {
    if (where.enabled && !sync.enabled) return { count: 0 };
    if (where.orgId && where.orgId !== sync.orgId) return { count: 0 };
    if (
      where.leaseUntil instanceof Date &&
      sync.leaseUntil?.getTime() !== where.leaseUntil.getTime()
    )
      return { count: 0 };
    if (where.OR && sync.leaseUntil && sync.leaseUntil > new Date())
      return { count: 0 };
    Object.assign(sync, data);
    return { count: 1 };
  });
  mock(t, db, "$queryRaw", async () => []);
  mock(t, db, "$transaction", async (fn: any) => fn(db));
  mock(t, db, "$executeRaw", async (sql: any) => {
    writes.push(sql);
    return 1;
  });
  mock(t, globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(
      (init.headers as Record<string, string>).Authorization,
      "Bearer test",
    );
    queries.push(url);
    let data: any;
    if (url.includes("/deleted/")) {
      const end = new URL(url).searchParams.get("end")!;
      data = {
        latestDateCovered: deletionFeedBehind
          ? new Date(now - 6 * 3600000).toISOString()
          : end,
        earliestDateAvailable: new Date(now - 10 * 86_400_000).toISOString(),
        deletedRecords: deletionFeedBehind
          ? []
          : [{ id: id1, deletedDate: end }],
      };
    } else if (url.includes("/query/locator")) {
      data = { done: true, totalSize: 2, records: [futureRecord] };
    } else if (url.includes("/query?q=")) {
      const soql = new URL(url).searchParams.get("q")!;
      data = soql.includes("Opt_out_ALL_Comms__c")
        ? soql.includes("NOT (")
          ? {
              done: true,
              totalSize: soql.includes("SystemModstamp >=") ? 0 : 1,
              records: soql.includes("SystemModstamp >=") ? [] : [record(id1)],
            }
          : failExclusionPage
            ? { done: false, totalSize: 1, records: [{ Id: id2 }] }
            : { done: true, totalSize: 1, records: [{ Id: id2 }] }
        : soql.includes("SystemModstamp >=")
          ? { done: true, totalSize: 1, records: [futureRecord] }
          : failPage
            ? { done: false, totalSize: 2, records: [record(id1)] }
            : {
                done: false,
                totalSize: 2,
                records: [record(id1)],
                nextRecordsUrl: "/services/data/v66.0/query/locator",
              };
    } else throw new Error(`Unexpected URL ${url}`);
    return new Response(JSON.stringify(data), { status: 200 });
  });

  await assert.rejects(runContactMirrorStep(), /incomplete Contact page/);
  assert.equal(sync.processed, 0);
  assert.equal(sync.queryCursor, null);
  assert.equal(writes.length, 0);
  failPage = false;
  await runContactMirrorStep();
  assert.equal(sync.processed, 1);
  assert.ok(sync.scanId);
  assert.equal(sync.queryCursor, "/services/data/v66.0/query/locator");
  assert.ok(
    new URL(queries.at(-1)!).searchParams.get("q")?.includes("Region__c"),
  );
  assert.ok(
    writes.some((sql) => sql.values?.includes('{"Region__c":"South"}')),
  );
  await runContactMirrorStep();
  assert.equal(sync.phase, "changes");
  assert.equal(sync.scanId, null);
  assert.equal(sync.lastFullCount, 2);
  const sqlText = (sql: any) =>
    (Array.isArray(sql) ? sql : sql.strings).join("");
  const contactInserts = () =>
    writes.filter((sql) =>
      sqlText(sql).includes('INSERT INTO "forcemultiplier"."ContactMirror"'),
    );
  assert.equal(contactInserts().length, 1);
  assert.ok(
    writes.some((sql) => sqlText(sql).includes('SET "lastSeenScan" =')),
  );
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][1].count, 1);
  assert.ok(writes.some((sql) => sqlText(sql).includes("IS DISTINCT FROM")));
  clock += 60_000;
  sync.dueAt = new Date(clock + 86_400_000);
  await runContactMirrorStep();
  assert.equal(contactInserts().length, 2);
  assert.equal(sync.phase, "deletions");
  assert.ok(sync.dueAt.getTime() <= clock);
  deletionFeedBehind = true;
  const before = sync.deletedThrough;
  sync.error = "Previous deletion error";
  await runContactMirrorStep();
  assert.equal(sync.phase, "waiting_deletions");
  assert.equal(sync.deletedThrough, before);
  assert.equal(sync.lastCompletedAt, undefined);
  assert.equal(sync.error, null);
  assert.ok(sync.dueAt.getTime() > clock);
  deletionFeedBehind = false;
  clock = sync.dueAt.getTime();
  await runContactMirrorStep();
  assert.equal(sync.phase, "idle");
  assert.ok(sync.lastCompletedAt);
  assert.ok(
    writes.some((sql) => sqlText(sql).includes('"normalizedEmail" = NULL')),
  );
  assert.ok(
    writes.some((sql) =>
      sqlText(sql).includes(
        'UPDATE "forcemultiplier"."Person" p SET unavailable = true, email = NULL, "optedOut" = false',
      ),
    ),
  );
  assert.ok(sync.dueAt.getTime() <= clock + 5 * 60_000);
  assert.ok(writes.some((sql) => sqlText(sql).includes('"extraFields" =')));
  const status = await contactMirrorState();
  assert.equal(status.phase, "idle");
  assert.equal(JSON.stringify(status).includes("example.org"), false);
  assert.equal(
    queries.filter((url) => url.includes("/query/locator")).length,
    1,
  );
  const staleCursor = new Date(now - 11 * 86_400_000);
  Object.assign(sync, {
    phase: "deletions",
    deletedThrough: staleCursor,
    scanUntil: new Date(now - 10 * 86_400_000),
    dueAt: new Date(0),
  });
  assert.deepEqual(await runContactMirrorStep(), { rebuilding: true });
  assert.equal(sync.phase, "bootstrap");
  assert.equal(sync.deletedThrough, null);
  connectedOrg = "different-org";
  assert.deepEqual(await runContactMirrorStep(), { paused: true });
  assert.equal(sync.enabled, false);
  connectedOrg = "org-1";
  Object.assign(sync, {
    enabled: true,
    exclusions: {
      conjunction: "AND",
      items: [
        {
          field: "Opt_out_ALL_Comms__c",
          type: "boolean",
          operator: "eq",
          value: "true",
          conjunction: "AND",
        },
      ],
    },
    phase: "bootstrap",
    cursor: null,
    deletedThrough: null,
    scanUntil: null,
    queryCursor: null,
    scanId: null,
    processed: 0,
    total: 0,
    leaseUntil: null,
    dueAt: new Date(0),
  });
  await runContactMirrorStep();
  assert.equal(sync.phase, "excluded");
  assert.ok(
    new URL(queries.at(-1)!).searchParams
      .get("q")
      ?.includes("NOT (Opt_out_ALL_Comms__c = true)"),
  );
  failExclusionPage = true;
  await assert.rejects(runContactMirrorStep(), /incomplete exclusion page/);
  assert.equal(sync.phase, "excluded");
  assert.equal(
    writes.some((sql) =>
      sqlText(sql).includes('DELETE FROM "forcemultiplier"."ContactMirror"'),
    ),
    false,
  );
  failExclusionPage = false;
  await runContactMirrorStep();
  assert.equal(sync.phase, "changes");
  assert.equal(sync.lastFullCount, 1);
  assert.ok(
    writes.some(
      (sql) =>
        sqlText(sql).includes(
          'DELETE FROM "forcemultiplier"."ContactMirror"',
        ) && sql.values?.includes(id2),
    ),
  );
  clock += 60_000;
  await runContactMirrorStep();
  assert.equal(sync.phase, "excluded");
  await runContactMirrorStep();
  assert.equal(sync.phase, "deletions");
  assert.ok(
    new URL(queries.at(-1)!).searchParams
      .get("q")
      ?.includes("SystemModstamp >="),
  );
});

test("Contact mirror refuses malformed identity and opt-out values", () => {
  assert.throws(() =>
    mirrorContactRow(
      {
        Id: "bad",
        HasOptedOutOfEmail: false,
        SystemModstamp: new Date().toISOString(),
      },
      "org-1",
    ),
  );
  assert.throws(() =>
    mirrorContactRow(
      {
        Id: "003000000000000001",
        HasOptedOutOfEmail: "false",
        SystemModstamp: new Date().toISOString(),
      },
      "org-1",
    ),
  );
  const contact = mirrorContactRow(
    {
      Id: "003000000000000001",
      Email: " Mixed.Case@Example.org ",
      HasOptedOutOfEmail: true,
      SystemModstamp: new Date().toISOString(),
    },
    "org-1",
  );
  assert.equal(contact.email, "Mixed.Case@Example.org");
  assert.equal(contact.normalizedEmail, "mixed.case@example.org");
  assert.deepEqual(contact.extraFields, {});
  assert.deepEqual(
    mirrorContactRow(
      {
        Id: "003000000000000001",
        HasOptedOutOfEmail: false,
        SystemModstamp: new Date().toISOString(),
        Region__c: null,
        Donor_Type__c: "Major Donor - Tier 1",
        mito_Registry__c: true,
        All_Mito_Connections__c: "Self; ",
      },
      "org-1",
      [
        "Region__c",
        "Donor_Type__c",
        "mito_Registry__c",
        "All_Mito_Connections__c",
      ],
    ).extraFields,
    {
      Region__c: null,
      Donor_Type__c: "Major Donor - Tier 1",
      mito_Registry__c: true,
      All_Mito_Connections__c: "Self; ",
    },
  );
  assert.throws(() =>
    mirrorContactRow(
      {
        Id: "003000000000000001",
        HasOptedOutOfEmail: false,
        SystemModstamp: new Date().toISOString(),
      },
      "org-1",
      ["Region__c"],
    ),
  );
});

test("Contact formulas require only stored local dependencies and deterministic functions", () => {
  const fields = [
    { name: "Count__c", type: "double", calculated: false },
    { name: "Birthdate", type: "date", calculated: false },
    {
      name: "mito_Registry__c",
      type: "boolean",
      calculated: true,
      calculatedFormula: "IF(Count__c > 0, TRUE, FALSE)",
    },
    {
      name: "Nested__c",
      type: "string",
      calculated: true,
      calculatedFormula: 'IF(mito_Registry__c, "Registry", "")',
    },
    {
      name: "Age__c",
      type: "double",
      calculated: true,
      calculatedFormula: "YEAR(TODAY()) - YEAR(Birthdate)",
    },
    {
      name: "Age_Label__c",
      type: "string",
      calculated: true,
      calculatedFormula: 'IF(Age__c < 18, "Child", "Adult")',
    },
    {
      name: "Account_Name__c",
      type: "string",
      calculated: true,
      calculatedFormula: "Account.Name",
    },
    {
      name: "Context__c",
      type: "string",
      calculated: true,
      calculatedFormula: "$User.Name",
    },
    {
      name: "Unknown__c",
      type: "string",
      calculated: true,
      calculatedFormula: "Some_Other_Field__c",
    },
  ];
  const field = (name: string) => fields.find((item) => item.name === name)!;
  assert.equal(mirrorFieldAllowed(field("mito_Registry__c"), fields), true);
  assert.equal(mirrorFieldAllowed(field("Nested__c"), fields), true);
  assert.match(mirrorFieldReason(field("Age_Label__c"), fields)!, /TODAY/);
  assert.match(
    mirrorFieldReason(field("Account_Name__c"), fields)!,
    /related record/,
  );
  assert.match(
    mirrorFieldReason(field("Context__c"), fields)!,
    /syntax needs review/,
  );
  assert.match(
    mirrorFieldReason(field("Unknown__c"), fields)!,
    /Some_Other_Field__c/,
  );
  assert.deepEqual(mirrorFormulaDefinitions(["Nested__c"], fields), {
    Nested__c: field("Nested__c").calculatedFormula,
    mito_Registry__c: field("mito_Registry__c").calculatedFormula,
  });
  assert.equal(
    mirrorFieldReason({ name: "Email", type: "email" }),
    "Always included",
  );
  assert.match(
    mirrorFieldReason({ name: "Notes__c", type: "textarea" })!,
    /Long text/,
  );
  assert.equal(
    mirrorFieldReason({ name: "Connection_to_Mito__c", type: "string" }),
    null,
  );
});

test("formula edits restart mirror coverage and unsafe edits pause it", async (t) => {
  const oldKey = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  t.after(() => {
    process.env.APP_ENCRYPTION_KEY = oldKey;
  });
  const now = Date.now();
  const sync: any = {
    id: "salesforce",
    enabled: true,
    orgId: "org-1",
    fields: ["Formula__c"],
    formulaDefinitions: { Formula__c: "Old__c" },
    exclusions: { conjunction: "AND", items: [] },
    phase: "idle",
    cursor: new Date(now - 5 * 60_000),
    deletedThrough: new Date(now - 5 * 60_000),
    scanUntil: null,
    queryCursor: null,
    scanId: null,
    processed: 0,
    total: 0,
    leaseUntil: null,
    dueAt: new Date(0),
    error: null,
  };
  let formula = "IF(Stored__c, TRUE, FALSE)";
  const queries: string[] = [];
  mock(t, db.connection, "findUnique", async () => ({
    provider: "salesforce",
    externalId: "org-1",
    version: 1,
    instanceUrl: "https://org.my.salesforce.com",
    tokens: encrypt(
      JSON.stringify({ accessToken: "test", refreshToken: "test" }),
    ),
    expiresAt: new Date(now + 3600_000),
  }));
  mock(t, db.contactMirrorSync, "findUniqueOrThrow", async () => ({ ...sync }));
  mock(t, db.contactMirrorSync, "update", async ({ data }: any) => {
    Object.assign(sync, data);
    return { ...sync };
  });
  mock(t, db.contactMirrorSync, "updateMany", async ({ data }: any) => {
    Object.assign(sync, data);
    return { count: 1 };
  });
  mock(t, db, "$queryRaw", async () => []);
  mock(t, db, "$executeRaw", async () => 1);
  mock(t, db, "$transaction", async (fn: any) => fn(db));
  mock(t, globalThis, "fetch", async (url: string) => {
    if (url.endsWith("/sobjects/Contact/describe"))
      return Response.json({
        name: "Contact",
        fields: [
          { name: "Stored__c", type: "boolean", calculated: false },
          {
            name: "Formula__c",
            type: "boolean",
            calculated: true,
            calculatedFormula: formula,
          },
        ],
      });
    const query = new URL(url).searchParams.get("q")!;
    queries.push(query);
    return Response.json({
      done: true,
      totalSize: 1,
      records: [
        {
          Id: "003000000000000001",
          HasOptedOutOfEmail: false,
          SystemModstamp: new Date(now - 6 * 60_000).toISOString(),
          Formula__c: true,
        },
      ],
    });
  });
  await runContactMirrorStep();
  assert.equal(sync.formulaDefinitions.Formula__c, formula);
  assert.equal(sync.lastFullCount, 1);
  assert.equal(sync.phase, "changes");
  assert.doesNotMatch(queries[0], /SystemModstamp >=/);
  formula = "IF(TODAY() > DATE(2026, 1, 1), TRUE, FALSE)";
  sync.phase = "idle";
  sync.dueAt = new Date(0);
  assert.deepEqual(await runContactMirrorStep(), { paused: true });
  assert.equal(sync.enabled, false);
  assert.match(sync.error, /TODAY/);
  assert.equal(queries.length, 1);
});

test("Contact mirror field changes require a paused, same-org mirror and clear old values", async (t) => {
  const oldKey = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  t.after(() => {
    process.env.APP_ENCRYPTION_KEY = oldKey;
  });
  const sync: any = {
    id: "salesforce",
    enabled: false,
    orgId: "org-1",
    fields: ["Old__c"],
    formulaDefinitions: {},
    exclusions: { conjunction: "AND", items: [] },
    phase: "idle",
    cursor: new Date(),
    deletedThrough: new Date(),
    lastFullCount: 10,
    lastCompletedAt: new Date(),
  };
  let cleared = 0;
  let connectedOrg = "org-1";
  let donorFormula = 'IF(Region__c = "South", "Major", "")';
  mock(t, db.connection, "findUnique", async () => ({
    provider: "salesforce",
    externalId: connectedOrg,
    version: 1,
    instanceUrl: "https://org.my.salesforce.com",
    tokens: encrypt(
      JSON.stringify({ accessToken: "test", refreshToken: "test" }),
    ),
    expiresAt: new Date(Date.now() + 3600_000),
  }));
  mock(t, db.contactMirrorSync, "findUnique", async () => ({ ...sync }));
  mock(t, db.contactMirrorSync, "updateMany", async ({ where, data }: any) => {
    if (where.enabled === false && sync.enabled) return { count: 0 };
    Object.assign(sync, data);
    if (data.formulaDefinitions === Prisma.DbNull)
      sync.formulaDefinitions = null;
    return { count: 1 };
  });
  mock(t, db.contactMirrorSync, "upsert", async ({ update }: any) => {
    Object.assign(sync, update);
    return { ...sync };
  });
  mock(t, db, "$queryRaw", async () => []);
  mock(t, db, "$transaction", async (fn: any) => fn(db));
  mock(t, db, "$executeRaw", async () => {
    cleared++;
    return 10;
  });
  mock(t, globalThis, "fetch", async (url: string) => {
    if (url.includes("/query?q=")) {
      const query = new URL(url).searchParams.get("q")!;
      assert.match(
        query,
        /Opt_out_ALL_Comms__c = true|Contact_Type__c = 'Child'/,
      );
      assert.match(query, /LIMIT 1$/);
      return new Response(
        JSON.stringify({ done: true, totalSize: 0, records: [] }),
        { status: 200 },
      );
    }
    assert.match(url, /\/sobjects\/Contact\/describe$/);
    return new Response(
      JSON.stringify({
        name: "Contact",
        fields: [
          { name: "Region__c", type: "string", calculated: false },
          {
            name: "Formula__c",
            type: "string",
            calculated: true,
            calculatedFormula: "TODAY()",
          },
          {
            name: "Donor_Type__c",
            type: "string",
            calculated: true,
            calculatedFormula: donorFormula,
          },
          { name: "Sensitive__c", type: "encryptedstring", calculated: false },
          {
            name: "Opt_out_ALL_Comms__c",
            type: "boolean",
            calculated: false,
            filterable: true,
          },
          {
            name: "Contact_Type__c",
            type: "picklist",
            calculated: false,
            filterable: true,
          },
          {
            name: "Contact_Type_Age__c",
            type: "string",
            calculated: true,
            calculatedFormula: "IF(Age__c < 18, 'CHILD', 'ADULT')",
            filterable: true,
          },
        ],
      }),
      { status: 200 },
    );
  });
  await assert.rejects(
    setContactMirrorFields(["Account.Name"]),
    /distinct Contact fields/,
  );
  await assert.rejects(
    setContactMirrorFields(["Region__c", "Region__c"]),
    /distinct Contact fields/,
  );
  await assert.rejects(
    setContactMirrorFields(["Formula__c"]),
    /cannot be mirrored/,
  );
  sync.enabled = true;
  await assert.rejects(
    setContactMirrorFields(["Donor_Type__c"]),
    /Pause the mirror/,
  );
  sync.enabled = false;
  await assert.rejects(
    setContactMirrorFields(["Sensitive__c"]),
    /cannot be mirrored/,
  );
  sync.enabled = true;
  await assert.rejects(
    setContactMirrorFields(["Region__c"]),
    /Pause the mirror/,
  );
  assert.deepEqual(sync.fields, ["Old__c"]);
  sync.enabled = false;
  const state = await setContactMirrorFields(["Region__c", "Donor_Type__c"]);
  assert.deepEqual(state.fields, ["Region__c", "Donor_Type__c"]);
  assert.deepEqual(sync.formulaDefinitions, {
    Donor_Type__c: 'IF(Region__c = "South", "Major", "")',
  });
  assert.equal(sync.phase, "bootstrap");
  assert.equal(sync.cursor, null);
  assert.equal(sync.lastFullCount, null);
  assert.equal(cleared, 1);
  await setContactMirrorFields(["Region__c", "Donor_Type__c"]);
  assert.equal(cleared, 1);
  const exclusions = {
    conjunction: "OR" as const,
    items: [
      {
        field: "Opt_out_ALL_Comms__c",
        type: "boolean",
        operator: "eq",
        value: "true",
        conjunction: "AND" as const,
      },
      {
        field: "Contact_Type__c",
        type: "picklist",
        operator: "eq",
        value: "Child",
        conjunction: "AND" as const,
      },
    ],
  };
  await assert.rejects(
    setContactMirrorExclusions({
      conjunction: "AND",
      items: [
        {
          field: "Contact_Type_Age__c",
          type: "string",
          operator: "eq",
          value: "CHILD",
          conjunction: "AND",
        },
      ],
    }),
    /cannot be used/,
  );
  await setContactMirrorExclusions(exclusions);
  assert.deepEqual(sync.exclusions, exclusions);
  assert.equal(sync.phase, "bootstrap");
  sync.enabled = true;
  await assert.rejects(
    setContactMirrorExclusions({ conjunction: "AND", items: [] }),
    /Pause the mirror/,
  );
  sync.enabled = false;
  connectedOrg = "different-org";
  await assert.rejects(setContactMirrorFields([]), /Salesforce org changed/);
  assert.deepEqual(sync.fields, ["Region__c", "Donor_Type__c"]);
  connectedOrg = "org-1";
  donorFormula = "TODAY()";
  sync.exclusions = {
    conjunction: "AND",
    items: [
      {
        field: "Donor_Type__c",
        type: "string",
        operator: "eq",
        value: "Major",
        conjunction: "AND",
      },
    ],
  };
  await setContactMirrorFields([]);
  assert.equal(sync.formulaDefinitions, null);
  assert.match(sync.error, /Donor_Type__c/);
  await assert.rejects(setContactMirrorEnabled(true, "user"), /Donor_Type__c/);
  await setContactMirrorExclusions({ conjunction: "AND", items: [] });
  assert.deepEqual(sync.formulaDefinitions, {});
  await setContactMirrorEnabled(true, "user");
  assert.equal(sync.enabled, true);
});

test("new fields preserve the completed scan and support Workbench or paginated Salesforce reads", async (t) => {
  const old = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  t.after(() => {
    process.env.APP_ENCRYPTION_KEY = old;
  });
  const stamp = new Date();
  const sync: any = {
    id: "salesforce",
    orgId: "org",
    phase: "idle",
    enabled: false,
    fields: [],
    formulaDefinitions: {},
    exclusions: { conjunction: "AND", items: [] },
    cursor: stamp,
    deletedThrough: stamp,
    lastCompletedAt: stamp,
    lastFullCount: 2,
  };
  mock(t, db.connection, "findUnique", async () => ({
    externalId: "org",
    instanceUrl: "https://org.my.salesforce.com",
    tokens: encrypt(JSON.stringify({ accessToken: "x", refreshToken: "y" })),
    expiresAt: new Date(Date.now() + 3600000),
  }));
  mock(t, db.contactMirrorSync, "findUnique", async () => ({ ...sync }));
  mock(t, db.contactMirrorSync, "findUniqueOrThrow", async () => ({ ...sync }));
  mock(t, db.contactMirrorSync, "updateMany", async ({ data }: any) => {
    Object.assign(sync, data);
    return { count: 1 };
  });
  mock(t, db.contactMirrorSync, "update", async ({ data }: any) =>
    Object.assign(sync, data),
  );
  mock(t, db, "$transaction", async (fn: any) => fn(db));
  const patches: any[] = [];
  mock(t, db, "$queryRaw", async (sql: any, ...values: any[]) => {
    if (sql.join("").includes(" AS missing")) return [{ missing: 1 }];
    assert.match(sql.join(""), /c\."extraFields" \|\| r\.patch/);
    patches.push(JSON.parse(values[0]));
    return [{ matched: 1, oversized: false }];
  });
  let reads = 0;
  mock(t, globalThis, "fetch", async (url: string) => {
    if (url.endsWith("/describe"))
      return Response.json({ fields: [{ name: "Flag__c", type: "boolean" }] });
    const q = new URL(url).searchParams.get("q")!;
    assert.match(q, /^SELECT Id, Flag__c FROM Contact/);
    reads++;
    if (reads === 2) assert.match(q, /Id > '003000000000000AAA'/);
    return Response.json(
      reads === 1
        ? {
            done: false,
            records: [{ Id: "003000000000000AAA", Flag__c: false }],
          }
        : { done: true, records: [] },
    );
  });
  Object.assign(sync, {
    phase: "waiting_deletions",
    lastCompletedAt: null,
    scanUntil: stamp,
  });
  await setContactMirrorFields(["Flag__c"]);
  assert.equal(sync.phase, "backfill");
  assert.equal(sync.cursor, stamp);
  assert.equal(patches.length, 0);
  await assert.rejects(
    importMirrorFields("wrong", [["003000000000000", "true"]]),
    /refresh/,
  );
  await importMirrorFields(sync.backfill.id, [["003000000000000", "true"]]);
  assert.deepEqual(patches[0], [
    { id: "003000000000000AAA", patch: { Flag__c: true } },
  ]);
  assert.equal(reads, 0);
  const job = sync.backfill;
  assert.deepEqual(await importMirrorFields(job.id), { missing: 1 });
  assert.equal(sync.phase, "backfill");
  await importMirrorFields(job.id, undefined, 1);
  assert.equal(sync.phase, "deletions");
  assert.equal(sync.cursor, stamp);
  Object.assign(sync, { phase: "backfill", backfill: job });
  sync.enabled = true;
  await runContactMirrorStep();
  assert.equal(sync.phase, "backfill");
  await runContactMirrorStep();
  assert.equal(sync.phase, "deletions");
  assert.equal(sync.cursor, stamp);
  assert.equal(sync.deletedThrough, stamp);
  assert.equal(patches[1][0].patch.Flag__c, false);
});

test("Workbench CSV handles reordered columns, quoting, blanks, and equivalent Contact IDs", () => {
  const types = { Name__c: "string", Value__c: "currency" };
  const input =
    '\uFEFFValue__c,Id,Name__c\r\n,003000000000000,"North, ""East"""';
  assert.deepEqual(
    [...mirrorCsvBatches(input, types)],
    [[["003000000000000AAA", 'North, "East"', ""]]],
  );
  assert.throws(
    () => [...mirrorCsvBatches(input + "\n2,003000000000000AAA,x", types)],
    /Duplicate/,
  );
  assert.throws(
    () => [...mirrorCsvBatches(input + "\nbad,003000000000001,y", types)],
    /Invalid number/,
  );
});
