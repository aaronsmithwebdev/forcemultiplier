import assert from "node:assert/strict";
import test from "node:test";
import { db } from "../lib/db";
import { encrypt } from "../lib/security";
import type { ObjectMetadata } from "../lib/salesforce";
import {
  interpretSalesforceValue,
  parseInboundRecords,
  runSalesforcePreferenceSync,
  salesforcePreferenceQuery,
  serializePreferenceValue,
  validatePreferenceMapping,
} from "../lib/preference-sync";

function mockMethod(t: any, target: any, name: string, fn: any) {
  const original = target[name];
  target[name] = fn;
  t.after(() => {
    target[name] = original;
  });
}

const contactMeta: ObjectMetadata = {
  name: "Contact",
  label: "Contact",
  queryable: true,
  createable: true,
  updateable: true,
  childRelationships: [
    {
      relationshipName: "Preferences__r",
      childSObject: "Preference__c",
      field: "Contact__c",
    },
  ],
  fields: [
    {
      name: "HasOptedOutOfEmail",
      label: "Email Opt Out",
      type: "boolean",
      updateable: true,
      createable: true,
      filterable: true,
    },
    {
      name: "Newsletter_Opt_In__c",
      label: "Newsletter Opt In",
      type: "boolean",
      updateable: true,
      createable: true,
      filterable: true,
    },
    {
      name: "Research_Preference__c",
      label: "Research Preference",
      type: "picklist",
      updateable: true,
      createable: true,
      filterable: true,
      restrictedPicklist: true,
      picklistValues: [
        { label: "Opted In", value: "Opted In", active: true },
        { label: "Opted Out", value: "Opted Out", active: true },
        { label: "Legacy", value: "Legacy", active: false },
      ],
    },
  ],
};

const preferenceObjectMeta: ObjectMetadata = {
  name: "Preference__c",
  label: "Preference",
  queryable: true,
  createable: true,
  updateable: true,
  childRelationships: [],
  fields: [
    {
      name: "Contact__c",
      label: "Contact",
      type: "reference",
      relationshipName: "Contact__r",
      referenceTo: ["Contact"],
      createable: true,
      updateable: true,
      filterable: true,
    },
    {
      name: "Category__c",
      label: "Category",
      type: "picklist",
      createable: true,
      updateable: true,
      filterable: true,
      restrictedPicklist: true,
      picklistValues: [
        { label: "Mito News", value: "Mito News", active: true },
        { label: "Events", value: "Events", active: true },
      ],
    },
    {
      name: "Status__c",
      label: "Status",
      type: "picklist",
      createable: true,
      updateable: true,
      filterable: true,
      restrictedPicklist: true,
      picklistValues: [
        { label: "Opted In", value: "Opted In", active: true },
        { label: "Opted Out", value: "Opted Out", active: true },
      ],
    },
    {
      name: "ReadOnly__c",
      label: "Read Only",
      type: "string",
      createable: false,
      updateable: false,
      filterable: true,
    },
  ],
};

test("validatePreferenceMapping validates Contact and child Preference objects and rejects unsafe targets", () => {
  const contactBool = validatePreferenceMapping(
    {
      objectName: "Contact",
      fieldName: "Newsletter_Opt_In__c",
      optedInValue: "TRUE",
      optedOutValue: "FALSE",
    },
    contactMeta,
  );
  assert.deepEqual(contactBool, {
    objectName: "Contact",
    contactField: null,
    contactRelationship: null,
    matchField: null,
    matchValue: null,
    fieldName: "Newsletter_Opt_In__c",
    fieldType: "boolean",
    optedInValue: "true",
    optedOutValue: "false",
  });

  const childMapping = validatePreferenceMapping(
    {
      objectName: "Preference__c",
      contactField: "Contact__c",
      matchField: "Category__c",
      matchValue: "Mito News",
      fieldName: "Status__c",
      optedInValue: "Opted In",
      optedOutValue: "Opted Out",
    },
    preferenceObjectMeta,
  );
  assert.equal(childMapping.contactRelationship, "Contact__r");
  assert.equal(childMapping.matchField, "Category__c");
  assert.equal(childMapping.matchValue, "Mito News");
  assert.equal(childMapping.fieldType, "picklist");

  // Rejects Contact.HasOptedOutOfEmail (governed by Suppressions)
  assert.throws(
    () =>
      validatePreferenceMapping(
        {
          objectName: "Contact",
          fieldName: "HasOptedOutOfEmail",
          optedInValue: "false",
          optedOutValue: "true",
        },
        contactMeta,
      ),
    /Suppressions/,
  );

  // Rejects inactive or invalid restricted picklist value
  assert.throws(
    () =>
      validatePreferenceMapping(
        {
          objectName: "Contact",
          fieldName: "Research_Preference__c",
          optedInValue: "Legacy",
          optedOutValue: "Opted Out",
        },
        contactMeta,
      ),
    /active picklist/,
  );

  // Rejects identical values
  assert.throws(
    () =>
      validatePreferenceMapping(
        {
          objectName: "Contact",
          fieldName: "Newsletter_Opt_In__c",
          optedInValue: "true",
          optedOutValue: "true",
        },
        contactMeta,
      ),
    /opposite true\/false/,
  );

  // Rejects child object without Contact link field
  assert.throws(
    () =>
      validatePreferenceMapping(
        {
          objectName: "Preference__c",
          fieldName: "Status__c",
          optedInValue: "Opted In",
          optedOutValue: "Opted Out",
        },
        preferenceObjectMeta,
      ),
    /Contact lookup/,
  );

  // Rejects non-updateable field
  assert.throws(
    () =>
      validatePreferenceMapping(
        {
          objectName: "Preference__c",
          contactField: "Contact__c",
          fieldName: "ReadOnly__c",
          optedInValue: "Yes",
          optedOutValue: "No",
        },
        preferenceObjectMeta,
      ),
    /cannot update/,
  );
});

test("serializePreferenceValue and interpretSalesforceValue handle booleans, inverted booleans, and strings", () => {
  const normalBool = {
    fieldType: "boolean",
    optedInValue: "true",
    optedOutValue: "false",
  };
  assert.equal(serializePreferenceValue(normalBool, true), true);
  assert.equal(serializePreferenceValue(normalBool, false), false);
  assert.equal(interpretSalesforceValue(normalBool, true), true);
  assert.equal(interpretSalesforceValue(normalBool, false), false);
  assert.equal(interpretSalesforceValue(normalBool, null), null);

  const invertedBool = {
    fieldType: "boolean",
    optedInValue: "false",
    optedOutValue: "true",
  };
  assert.equal(serializePreferenceValue(invertedBool, true), false);
  assert.equal(serializePreferenceValue(invertedBool, false), true);
  assert.equal(interpretSalesforceValue(invertedBool, false), true);
  assert.equal(interpretSalesforceValue(invertedBool, true), false);

  const picklist = {
    fieldType: "picklist",
    optedInValue: "Opted In",
    optedOutValue: "Opted Out",
  };
  assert.equal(serializePreferenceValue(picklist, true), "Opted In");
  assert.equal(serializePreferenceValue(picklist, false), "Opted Out");
  assert.equal(interpretSalesforceValue(picklist, "Opted In"), true);
  assert.equal(interpretSalesforceValue(picklist, "Opted Out"), false);
  assert.equal(interpretSalesforceValue(picklist, "Unknown"), null);
  assert.equal(interpretSalesforceValue(picklist, null), null);
});

test("salesforcePreferenceQuery scopes Contact checkboxes and child Preference objects accurately", () => {
  const cursor = new Date("2026-12-01T00:00:00.000Z");
  const boundary = new Date("2026-12-02T00:00:00.000Z");

  const contactBoolMapping = {
    objectName: "Contact",
    contactField: null,
    contactRelationship: null,
    matchField: null,
    matchValue: null,
    fieldName: "Newsletter_Opt_In__c",
    fieldType: "boolean",
    optedInValue: "true",
    optedOutValue: "false",
  };
  const initialBool = salesforcePreferenceQuery(
    contactBoolMapping,
    null,
    boundary,
  );
  assert.match(initialBool, /Newsletter_Opt_In__c = true/);
  assert.match(initialBool, /SystemModstamp <= 2026-12-02T00:00:00.000Z/);

  const incrementalBool = salesforcePreferenceQuery(
    contactBoolMapping,
    cursor,
    boundary,
  );
  assert.doesNotMatch(incrementalBool, /Newsletter_Opt_In__c = true/);
  assert.match(incrementalBool, /SystemModstamp > 2026-12-01T00:00:00.000Z/);

  const childMapping = {
    objectName: "Preference__c",
    contactField: "Contact__c",
    contactRelationship: "Contact__r",
    matchField: "Category__c",
    matchValue: "Mito News",
    fieldName: "Status__c",
    fieldType: "picklist",
    optedInValue: "Opted In",
    optedOutValue: "Opted Out",
  };
  const childQuery = salesforcePreferenceQuery(childMapping, cursor, boundary);
  assert.match(
    childQuery,
    /^SELECT Id, Contact__c, Contact__r\.Email, Status__c, SystemModstamp FROM Preference__c WHERE/,
  );
  assert.match(childQuery, /Contact__c != null/);
  assert.match(childQuery, /Category__c = 'Mito News'/);
  assert.match(childQuery, /Status__c IN \('Opted In', 'Opted Out'\)/);
  assert.match(childQuery, /ORDER BY SystemModstamp, Id$/);

  const parsed = parseInboundRecords(childMapping, [
    {
      Id: "a01000000000000001",
      Contact__c: "003000000000000001",
      Contact__r: { Email: " ALICE@Example.org " },
      Status__c: "Opted In",
      SystemModstamp: "2026-12-01T12:00:00.000Z",
    },
  ]);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].email, "alice@example.org");
  assert.equal(parsed[0].contactId, "003000000000000001");
  assert.equal(parsed[0].recordId, "a01000000000000001");
  assert.equal(parsed[0].optedIn, true);
});

test("two-way sync handles Contact boolean updates, skips untouched defaults, and respects last-write-wins", async (t) => {
  const key = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "b".repeat(64);
  t.after(() => {
    if (key === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = key;
  });

  const sync = {
    id: "salesforce",
    enabled: true,
    orgId: "org-1",
    leaseUntil: null as Date | null,
  };
  const mapping = {
    id: "map-contact",
    categoryId: "cat-news",
    orgId: "org-1",
    objectName: "Contact",
    contactField: null,
    contactRelationship: null,
    matchField: null,
    matchValue: null,
    fieldName: "Newsletter_Opt_In__c",
    fieldType: "boolean",
    optedInValue: "true",
    optedOutValue: "false",
    version: 1,
    cursor: new Date("2026-12-01T00:00:00.000Z"),
    scanCursor: null,
    scanUntil: null,
    lastScannedAt: null,
  };

  // Existing local preferences:
  // - existing-opt-in@example.org was opted in at 08:00 -> SF unchecked at 10:00 -> should become false!
  // - local-newer@example.org opted out locally at 11:00 -> SF says true at 10:00 -> local wins & pushes false to SF!
  const localPrefs = new Map<
    string,
    {
      email: string;
      categoryId: string;
      optedIn: boolean;
      source: string;
      updatedAt: Date;
    }
  >([
    [
      "existing-opt-in@example.org",
      {
        email: "existing-opt-in@example.org",
        categoryId: "cat-news",
        optedIn: true,
        source: "subscriber",
        updatedAt: new Date("2026-12-01T08:00:00.000Z"),
      },
    ],
    [
      "local-newer@example.org",
      {
        email: "local-newer@example.org",
        categoryId: "cat-news",
        optedIn: false,
        source: "subscriber",
        updatedAt: new Date("2026-12-01T11:00:00.000Z"),
      },
    ],
  ]);

  const syncEvents: any[] = [];
  const preferenceEvents: any[] = [];
  const sfPatchBodies: any[] = [];

  mockMethod(
    t,
    db.salesforcePreferenceSync,
    "updateMany",
    async ({ data }: any) => {
      if (data.leaseUntil !== undefined) sync.leaseUntil = data.leaseUntil;
      return { count: 1 };
    },
  );
  mockMethod(
    t,
    db.salesforcePreferenceSync,
    "findUniqueOrThrow",
    async () => sync,
  );
  mockMethod(t, db.salesforcePreferenceSync, "findUnique", async () => sync);
  mockMethod(t, db.connection, "findUnique", async () => ({
    provider: "salesforce",
    externalId: "org-1",
    instanceUrl: "https://example.my.salesforce.com",
    expiresAt: new Date(Date.now() + 3_600_000),
    tokens: encrypt(
      JSON.stringify({ accessToken: "tok", refreshToken: "ref" }),
    ),
  }));
  mockMethod(t, db.preferenceSalesforceMapping, "findMany", async () => [
    mapping,
  ]);
  mockMethod(
    t,
    db.preferenceSalesforceMapping,
    "update",
    async ({ data }: any) => {
      Object.assign(mapping, data);
      return mapping;
    },
  );
  mockMethod(t, db.categoryPreference, "findMany", async ({ where }: any) =>
    [...localPrefs.values()].filter(
      (row) =>
        row.categoryId === where.categoryId &&
        where.email.in.includes(row.email),
    ),
  );
  mockMethod(
    t,
    db.categoryPreference,
    "upsert",
    async ({ where, create, update }: any) => {
      const email = where.email_categoryId.email;
      const prev = localPrefs.get(email);
      const next = prev ? { ...prev, ...update } : { ...create };
      localPrefs.set(email, next);
      return next;
    },
  );
  mockMethod(t, db.preferenceEvent, "createMany", async ({ data }: any) => {
    preferenceEvents.push(...data);
    return { count: data.length };
  });
  mockMethod(t, db.preferenceSyncEvent, "createMany", async ({ data }: any) => {
    for (const row of data) {
      if (!syncEvents.some((e) => e.dedupeKey === row.dedupeKey))
        syncEvents.push({
          id: `evt-${syncEvents.length + 1}`,
          attempts: 0,
          salesforceContactId: null,
          salesforceRecordId: null,
          error: null,
          processedAt: null,
          recordedAt: new Date(),
          availableAt: new Date(),
          ...row,
        });
    }
    return { count: data.length };
  });
  mockMethod(t, db.preferenceSyncEvent, "updateMany", async () => ({
    count: 0,
  }));
  mockMethod(t, db.preferenceSyncEvent, "findMany", async ({ where }: any) => {
    const statuses: string[] = where.status.in;
    return syncEvents.filter(
      (e) =>
        e.direction === where.direction &&
        statuses.includes(e.status) &&
        (where.salesforceContactId?.not === null
          ? e.salesforceContactId !== null
          : true),
    );
  });
  mockMethod(
    t,
    db.preferenceSyncEvent,
    "update",
    async ({ where, data }: any) => {
      const row = syncEvents.find((e) => e.id === where.id);
      if (row) {
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === "object" && "increment" in (v as any))
            row[k] = (row[k] ?? 0) + (v as any).increment;
          else row[k] = v;
        }
      }
      return row;
    },
  );
  mockMethod(t, db, "$queryRaw", async () =>
    [...localPrefs.values()].filter(
      (row) =>
        !syncEvents.some(
          (e) =>
            e.email === row.email &&
            e.categoryId === row.categoryId &&
            e.sourceUpdatedAt >= row.updatedAt &&
            e.status !== "superseded",
        ),
    ),
  );
  mockMethod(t, db, "$transaction", async (ops: any) =>
    typeof ops === "function" ? ops(db) : Promise.all(ops),
  );

  mockMethod(
    t,
    globalThis,
    "fetch",
    async (url: string, init?: RequestInit) => {
      const href = String(url);
      if (href.includes("/query?q=")) {
        const q = decodeURIComponent(href.split("?q=")[1]);
        if (q.includes("SystemModstamp")) {
          return Response.json({
            done: true,
            records: [
              // Brand new opt-in from SF -> imported
              {
                Id: "003000000000000001",
                Email: "sf-new@example.org",
                Newsletter_Opt_In__c: true,
                SystemModstamp: "2026-12-01T10:00:00.000Z",
              },
              // Untouched Contact with default false -> skipped
              {
                Id: "003000000000000002",
                Email: "untouched@example.org",
                Newsletter_Opt_In__c: false,
                SystemModstamp: "2026-12-01T10:00:00.000Z",
              },
              // Existing local opt-in unchecked in SF -> updated to false
              {
                Id: "003000000000000003",
                Email: "existing-opt-in@example.org",
                Newsletter_Opt_In__c: false,
                SystemModstamp: "2026-12-01T10:00:00.000Z",
              },
              // Stale SF true (10:00) vs newer local opt-out (11:00) -> local wins!
              {
                Id: "003000000000000004",
                Email: "local-newer@example.org",
                Newsletter_Opt_In__c: true,
                SystemModstamp: "2026-12-01T10:00:00.000Z",
              },
            ],
          });
        }
        // Outbound match query by email
        return Response.json({
          done: true,
          records: [
            {
              Id: "003000000000000004",
              Email: "local-newer@example.org",
              Newsletter_Opt_In__c: true,
            },
          ],
        });
      }
      if (href.includes("/composite/sobjects") && init?.method === "PATCH") {
        const payload = JSON.parse(String(init.body));
        sfPatchBodies.push(payload);
        return Response.json(
          payload.records.map((r: any) => ({ id: r.Id, success: true })),
        );
      }
      throw new Error(`Unexpected fetch: ${init?.method || "GET"} ${href}`);
    },
  );

  const result = await runSalesforcePreferenceSync();
  assert.deepEqual(result, { ran: true, mappings: 1 });

  // Inbound verification
  assert.equal(localPrefs.get("sf-new@example.org")?.optedIn, true);
  assert.equal(localPrefs.get("sf-new@example.org")?.source, "salesforce");
  assert.equal(localPrefs.has("untouched@example.org"), false);
  assert.equal(localPrefs.get("existing-opt-in@example.org")?.optedIn, false);
  assert.equal(localPrefs.get("local-newer@example.org")?.optedIn, false);
  assert.equal(preferenceEvents.length, 2);

  // Outbound verification: ONLY local-newer@example.org pushed (no echo of sf-new or existing-opt-in!)
  assert.equal(sfPatchBodies.length, 1);
  assert.deepEqual(sfPatchBodies[0].records, [
    {
      attributes: { type: "Contact" },
      Id: "003000000000000004",
      Newsletter_Opt_In__c: false,
    },
  ]);
  const outEvent = syncEvents.find(
    (e) =>
      e.direction === "forcemultiplier_to_salesforce" &&
      e.email === "local-newer@example.org",
  );
  assert.equal(outEvent?.status, "written");
});

test("two-way sync creates and updates child Preference__c records and imports Salesforce updates", async (t) => {
  const key = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "c".repeat(64);
  t.after(() => {
    if (key === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = key;
  });

  const sync = {
    id: "salesforce",
    enabled: true,
    orgId: "org-1",
    leaseUntil: null as Date | null,
  };
  const mapping = {
    id: "map-pref",
    categoryId: "cat-news",
    orgId: "org-1",
    objectName: "Preference__c",
    contactField: "Contact__c",
    contactRelationship: "Contact__r",
    matchField: "Category__c",
    matchValue: "Mito News",
    fieldName: "Status__c",
    fieldType: "picklist",
    optedInValue: "Opted In",
    optedOutValue: "Opted Out",
    version: 1,
    cursor: null as Date | null,
    scanCursor: null,
    scanUntil: null,
    lastScannedAt: null,
  };

  const localPrefs = new Map<
    string,
    {
      email: string;
      categoryId: string;
      optedIn: boolean;
      source: string;
      updatedAt: Date;
    }
  >([
    [
      "create-me@example.org",
      {
        email: "create-me@example.org",
        categoryId: "cat-news",
        optedIn: true,
        source: "subscriber",
        updatedAt: new Date("2026-12-01T12:00:00.000Z"),
      },
    ],
    [
      "update-me@example.org",
      {
        email: "update-me@example.org",
        categoryId: "cat-news",
        optedIn: false,
        source: "staff",
        updatedAt: new Date("2026-12-01T12:00:00.000Z"),
      },
    ],
  ]);

  const syncEvents: any[] = [];
  const sfCreates: any[] = [];
  const sfUpdates: any[] = [];

  mockMethod(
    t,
    db.salesforcePreferenceSync,
    "updateMany",
    async ({ data }: any) => {
      if (data.leaseUntil !== undefined) sync.leaseUntil = data.leaseUntil;
      return { count: 1 };
    },
  );
  mockMethod(
    t,
    db.salesforcePreferenceSync,
    "findUniqueOrThrow",
    async () => sync,
  );
  mockMethod(t, db.salesforcePreferenceSync, "findUnique", async () => sync);
  mockMethod(t, db.connection, "findUnique", async () => ({
    provider: "salesforce",
    externalId: "org-1",
    instanceUrl: "https://example.my.salesforce.com",
    expiresAt: new Date(Date.now() + 3_600_000),
    tokens: encrypt(
      JSON.stringify({ accessToken: "tok", refreshToken: "ref" }),
    ),
  }));
  mockMethod(t, db.preferenceSalesforceMapping, "findMany", async () => [
    mapping,
  ]);
  mockMethod(
    t,
    db.preferenceSalesforceMapping,
    "update",
    async ({ data }: any) => {
      Object.assign(mapping, data);
      return mapping;
    },
  );
  mockMethod(t, db.categoryPreference, "findMany", async ({ where }: any) =>
    [...localPrefs.values()].filter(
      (row) =>
        row.categoryId === where.categoryId &&
        where.email.in.includes(row.email),
    ),
  );
  mockMethod(
    t,
    db.categoryPreference,
    "upsert",
    async ({ where, create, update }: any) => {
      const email = where.email_categoryId.email;
      const prev = localPrefs.get(email);
      const next = prev ? { ...prev, ...update } : { ...create };
      localPrefs.set(email, next);
      return next;
    },
  );
  mockMethod(t, db.preferenceEvent, "createMany", async () => ({ count: 1 }));
  mockMethod(t, db.preferenceSyncEvent, "createMany", async ({ data }: any) => {
    for (const row of data) {
      if (!syncEvents.some((e) => e.dedupeKey === row.dedupeKey))
        syncEvents.push({
          id: `evt-${syncEvents.length + 1}`,
          attempts: 0,
          salesforceContactId: null,
          salesforceRecordId: null,
          error: null,
          processedAt: null,
          recordedAt: new Date(),
          availableAt: new Date(),
          ...row,
        });
    }
    return { count: data.length };
  });
  mockMethod(t, db.preferenceSyncEvent, "updateMany", async () => ({
    count: 0,
  }));
  mockMethod(t, db.preferenceSyncEvent, "findMany", async ({ where }: any) => {
    const statuses: string[] = where.status.in;
    return syncEvents.filter(
      (e) =>
        e.direction === where.direction &&
        statuses.includes(e.status) &&
        (where.salesforceContactId?.not === null
          ? e.salesforceContactId !== null
          : true),
    );
  });
  mockMethod(
    t,
    db.preferenceSyncEvent,
    "update",
    async ({ where, data }: any) => {
      const row = syncEvents.find((e) => e.id === where.id);
      if (row) {
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === "object" && "increment" in (v as any))
            row[k] = (row[k] ?? 0) + (v as any).increment;
          else row[k] = v;
        }
      }
      return row;
    },
  );
  mockMethod(t, db, "$queryRaw", async () =>
    [...localPrefs.values()].filter(
      (row) =>
        !syncEvents.some(
          (e) =>
            e.email === row.email &&
            e.categoryId === row.categoryId &&
            e.sourceUpdatedAt >= row.updatedAt &&
            e.status !== "superseded",
        ),
    ),
  );
  mockMethod(t, db, "$transaction", async (ops: any) =>
    typeof ops === "function" ? ops(db) : Promise.all(ops),
  );

  mockMethod(
    t,
    globalThis,
    "fetch",
    async (url: string, init?: RequestInit) => {
      const href = String(url);
      if (href.includes("/query?q=")) {
        const q = decodeURIComponent(href.split("?q=")[1]);
        if (q.includes("FROM Preference__c") && q.includes("SystemModstamp")) {
          return Response.json({
            done: true,
            records: [
              {
                Id: "a01000000000000099",
                Contact__c: "003000000000000099",
                Contact__r: { Email: "staff-sf@example.org" },
                Status__c: "Opted Out",
                SystemModstamp: "2026-12-01T11:30:00.000Z",
              },
            ],
          });
        }
        if (q.includes("FROM Contact WHERE Email IN")) {
          return Response.json({
            done: true,
            records: [
              { Id: "003000000000000010", Email: "create-me@example.org" },
              { Id: "003000000000000011", Email: "update-me@example.org" },
            ],
          });
        }
        if (q.includes("FROM Preference__c WHERE Contact__c IN")) {
          return Response.json({
            done: true,
            records: [
              {
                Id: "a01000000000000011",
                Contact__c: "003000000000000011",
                Status__c: "Opted In",
              },
            ],
          });
        }
      }
      if (href.includes("/composite/sobjects") && init?.method === "POST") {
        const payload = JSON.parse(String(init.body));
        sfCreates.push(payload);
        return Response.json(
          payload.records.map((_: any, i: number) => ({
            id: `a0100000000000010${i}`,
            success: true,
          })),
        );
      }
      if (href.includes("/composite/sobjects") && init?.method === "PATCH") {
        const payload = JSON.parse(String(init.body));
        sfUpdates.push(payload);
        return Response.json(
          payload.records.map((r: any) => ({ id: r.Id, success: true })),
        );
      }
      throw new Error(`Unexpected fetch: ${init?.method || "GET"} ${href}`);
    },
  );

  await runSalesforcePreferenceSync();

  // Staff opt-out in Salesforce Preference__c imported into MitoNews
  assert.equal(localPrefs.get("staff-sf@example.org")?.optedIn, false);
  assert.equal(localPrefs.get("staff-sf@example.org")?.source, "salesforce");

  // Missing Preference__c record created with Contact__c + Category__c + Status__c
  assert.equal(sfCreates.length, 1);
  assert.deepEqual(sfCreates[0].records, [
    {
      attributes: { type: "Preference__c" },
      Contact__c: "003000000000000010",
      Category__c: "Mito News",
      Status__c: "Opted In",
    },
  ]);

  // Existing Preference__c record updated in place
  assert.equal(sfUpdates.length, 1);
  assert.deepEqual(sfUpdates[0].records, [
    {
      attributes: { type: "Preference__c" },
      Id: "a01000000000000011",
      Status__c: "Opted Out",
    },
  ]);

  const createdEvt = syncEvents.find(
    (e) =>
      e.direction === "forcemultiplier_to_salesforce" &&
      e.email === "create-me@example.org",
  );
  assert.equal(createdEvt?.status, "created");
  assert.equal(createdEvt?.salesforceRecordId, "a01000000000000100");

  const updatedEvt = syncEvents.find(
    (e) =>
      e.direction === "forcemultiplier_to_salesforce" &&
      e.email === "update-me@example.org",
  );
  assert.equal(updatedEvt?.status, "written");
});
