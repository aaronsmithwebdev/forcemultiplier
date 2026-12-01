import test from "node:test";
import assert from "node:assert/strict";
import { db } from "../lib/db";
import {
  deliveryStep,
  importContact,
  managedContactRows,
  prepareContact,
  activityIssues,
  runBackgroundDeliveries,
  startDelivery,
} from "../lib/deliveries";
import { encrypt } from "../lib/security";

process.env.APP_ENCRYPTION_KEY = "a".repeat(64);

test("a manual email change requires a new snapshot before list delivery", async (t) => {
  mockMethod(t, db.pullRun, "findFirst", async () => ({
    id: "snapshot",
    fields: [],
    manualVersion: 1,
  }));
  mockMethod(t, db.audience, "findUnique", async () => ({ manualVersion: 2 }));
  await assert.rejects(
    startDelivery("audience", "list", []),
    /Pull contacts to apply manual email changes/,
  );
});

test("Constant Contact import excludes opt-outs and maps safe names and email", () => {
  assert.deepEqual(
    importContact({
      email: " person@example.com ",
      optedOut: false,
      data: { FirstName: "Ada", LastName: "Lovelace" },
    }),
    {
      email: "person@example.com",
      first_name: "Ada",
      last_name: "Lovelace",
    },
  );
  assert.equal(
    importContact({
      email: "opted-out@example.com",
      optedOut: true,
      data: {},
    }),
    null,
  );
  assert.equal(
    importContact({ email: "not-an-email", optedOut: false, data: {} }),
    null,
  );
});

test("Constant Contact import maps scalar and related Salesforce values", () => {
  assert.deepEqual(
    importContact(
      {
        email: "ada@example.com",
        optedOut: false,
        data: {
          Donation__c: 125.5,
          Account: { Member_Since__c: "2024-03-02T12:00:00.000Z" },
          Empty__c: null,
        },
      },
      [
        {
          source: "Donation__c",
          targetId: "one",
          targetName: "donation_amount",
          targetLabel: "Donation amount",
          targetType: "number",
        },
        {
          source: "Account.Member_Since__c",
          targetId: "two",
          targetName: "member_since",
          targetLabel: "Member since",
          targetType: "date",
        },
        {
          source: "Empty__c",
          targetId: "three",
          targetName: "empty",
          targetLabel: "Empty",
          targetType: "string",
        },
      ],
    ),
    {
      email: "ada@example.com",
      "cf:donation_amount": "125.5",
      "cf:member_since": "2024-03-02",
    },
  );
});

test("delivery issues explain local exclusions and provider row errors", () => {
  assert.equal(
    prepareContact(
      {
        salesforceId: "003-missing",
        name: "No Address",
        email: null,
        optedOut: false,
        data: {},
      },
      [],
    ).issue?.reason,
    "Missing email address",
  );
  assert.equal(
    prepareContact(
      {
        salesforceId: "003-opted-out",
        name: "Opted Out",
        email: "out@example.com",
        optedOut: true,
        data: {},
      },
      [],
    ).issue?.reason,
    "Opted out in Salesforce",
  );
  assert.equal(
    prepareContact(
      {
        salesforceId: "003-cc-opted-out",
        name: "Constant Contact Opt-out",
        email: "out-in-cc@example.com",
        optedOut: false,
        data: {},
      },
      [],
      true,
    ).issue?.reason,
    "Unsubscribed in Constant Contact",
  );
  assert.equal(
    activityIssues(
      ["{Line 2: Error: first_name}"],
      [
        {
          salesforceId: "003-provider",
          name: "Provider Error",
          email: "error@example.com",
        },
      ],
      "batch",
    )[0].email,
    "error@example.com",
  );
});

test("a delivery excludes every contact sharing an excluded email and commits once", async (t) => {
  let state: any = {
    id: "delivery",
    sourceRunId: "pull",
    excludeRunIds: ["excluded-pull"],
    accountId: "account",
    listId: "11111111-1111-4111-8111-111111111111",
    listName: "Members",
    managedListId: "managed",
    status: "pending",
    cursor: null,
    activityId: null,
    activityKind: null,
    activityProgress: 0,
    batch: null,
    mappings: [],
    total: 6,
    processed: 0,
    submitted: 0,
    skipped: 0,
    failed: 0,
    removed: 0,
    reconcileCursor: null,
    reconcileScannedAt: null,
    leaseUntil: null,
  };
  const update = async ({ where, data }: any) => {
    if (
      where.leaseUntil &&
      state.leaseUntil?.getTime() !== where.leaseUntil.getTime()
    )
      return { count: 0 };
    if (where.status?.in && !where.status.in.includes(state.status))
      return { count: 0 };
    if (where.activityId === null && state.activityId !== null)
      return { count: 0 };
    for (const [key, value] of Object.entries(data))
      state[key] =
        value && typeof value === "object" && "increment" in value
          ? state[key] + value.increment
          : value;
    return { count: 1 };
  };
  mockMethod(t, db.deliveryRun, "updateMany", update);
  mockMethod(t, db.deliveryRun, "findUnique", async () => ({ ...state }));
  mockMethod(t, db.deliveryRun, "findUniqueOrThrow", async () => ({
    ...state,
  }));
  mockMethod(t, db.deliveryIssue, "createMany", async ({ data }: any) => ({
    count: data.length,
  }));
  mockMethod(t, db, "$transaction", async (operations: any) =>
    Array.isArray(operations) ? Promise.all(operations) : operations(db),
  );
  mockMethod(t, db.audienceMember, "findMany", async ({ where }: any) =>
    where.runId?.in?.includes("excluded-pull")
      ? [{ normalizedEmail: "ada@example.com" }]
      : [
          {
            deliveryKey: "003000000000000001",
            personId: "person-one",
            salesforceId: "003000000000000001",
            email: "ada@example.com",
            normalizedEmail: "ada@example.com",
            optedOut: false,
            data: { FirstName: "Ada", LastName: "Lovelace" },
          },
          {
            deliveryKey: "003000000000000002",
            email: "ada@example.com",
            normalizedEmail: "ada@example.com",
            optedOut: false,
            data: { FirstName: "Different" },
          },
          {
            deliveryKey: "003000000000000003",
            email: "no@example.com",
            normalizedEmail: "no@example.com",
            optedOut: true,
            data: { FirstName: "No" },
          },
          {
            deliveryKey: "003000000000000004",
            email: "shared@example.com",
            normalizedEmail: "shared@example.com",
            optedOut: false,
            data: { FirstName: "Shared" },
          },
          {
            deliveryKey: "003000000000000005",
            email: "shared@example.com",
            normalizedEmail: "shared@example.com",
            optedOut: true,
            data: { FirstName: "Opted Out" },
          },
          {
            deliveryKey: "003000000000000006",
            email: "keep@example.com",
            normalizedEmail: "keep@example.com",
            optedOut: false,
            data: { FirstName: "Keep" },
          },
        ],
  );
  mockMethod(t, db, "$queryRaw", async (sql: any) =>
    sql.sql.includes('"Person"')
      ? []
      : [
          {
            email: "ada@example.com",
            deliveryKey: "003000000000000001",
            optedOut: false,
          },
          {
            email: "no@example.com",
            deliveryKey: "003000000000000003",
            optedOut: true,
          },
          {
            email: "shared@example.com",
            deliveryKey: "003000000000000004",
            optedOut: true,
          },
          {
            email: "keep@example.com",
            deliveryKey: "003000000000000006",
            optedOut: false,
          },
        ],
  );
  mockMethod(t, db.unsubscribeEvent, "findMany", async () => []);
  mockMethod(t, db.suppression, "findMany", async () => []);
  mockMethod(t, db.connection, "findUnique", async () => ({
    provider: "constant-contact",
    version: 1,
    externalId: "account",
    instanceUrl: "https://api.cc.email",
    tokens: encrypt(
      JSON.stringify({ accessToken: "access", refreshToken: "refresh" }),
    ),
    expiresAt: new Date(Date.now() + 3600000),
  }));
  let payload: any;
  let postCount = 0;
  let timeoutOnce = false;
  mockMethod(t, globalThis, "fetch", async (_url: any, init: any) => {
    if (init?.method === "POST") {
      postCount++;
      payload = JSON.parse(init.body);
      return Response.json({
        activity_id: "22222222-2222-4222-8222-222222222222",
        state: "initialized",
        percent_done: 1,
      });
    }
    if (timeoutOnce) {
      timeoutOnce = false;
      throw new DOMException("Timed out", "TimeoutError");
    }
    return Response.json({
      state: "completed",
      percent_done: 100,
      activity_errors: [],
      status: { error_count: 0 },
    });
  });

  const waiting = await deliveryStep("delivery");
  assert.equal(waiting.activityId, "22222222-2222-4222-8222-222222222222");
  assert.deepEqual(payload.import_data, [
    {
      email: "keep@example.com",
      first_name: "Keep",
    },
  ]);
  state.background = true;
  state.leaseUntil = new Date(Date.now() - 1000);
  let queued = true;
  mockMethod(t, db.deliveryRun, "findFirst", async ({ where }: any) => {
    assert.equal(where.background, true);
    if (!queued) return null;
    queued = false;
    return { ...state };
  });
  timeoutOnce = true;
  const interrupted = await runBackgroundDeliveries();
  assert.equal(interrupted.steps, 0);
  assert.equal(state.status, "running");
  assert.equal(state.leaseUntil, null);
  assert.equal(postCount, 1);
  queued = true;
  const resumed = await runBackgroundDeliveries();
  assert.equal(resumed.steps, 1);
  assert.equal(state.status, "reconciling");
  assert.equal(state.processed, 6);
  assert.equal(state.submitted, 1);
  assert.equal(state.skipped, 5);
  assert.equal(postCount, 1);
  state.reconcileScannedAt = new Date();
  state.leaseUntil = new Date(Date.now() - 1000);
  queued = true;
  mockMethod(t, db.managedList, "findUniqueOrThrow", async () => ({
    id: "managed",
    initializedAt: new Date(),
  }));
  mockMethod(t, db.managedList, "updateMany", async () => ({ count: 1 }));
  mockMethod(t, db.managedListMember, "findMany", async () => []);
  const finished = await runBackgroundDeliveries();
  assert.equal(finished.steps, 1);
  assert.equal(state.status, "completed");
  assert.equal(postCount, 1);
});

test("list reconciliation tracks desired contacts and preserves unrelated members", () => {
  assert.deepEqual(
    managedContactRows(
      [
        {
          contact_id: "desired-id",
          email_address: { address: "Desired@Example.com" },
        },
        {
          contact_id: "stale-id",
          email_address: { address: "stale@example.com" },
        },
        {
          contact_id: "unrelated-id",
          email_address: { address: "staff-added@example.com" },
        },
      ],
      new Set(["desired@example.com"]),
      new Map([["stale@example.com", { desiredDeliveryId: "old-delivery" }]]),
      "new-delivery",
    ),
    [
      {
        email: "desired@example.com",
        contactId: "desired-id",
        seenDeliveryId: "new-delivery",
        desiredDeliveryId: "new-delivery",
      },
      {
        email: "stale@example.com",
        contactId: "stale-id",
        seenDeliveryId: "new-delivery",
        desiredDeliveryId: "old-delivery",
      },
    ],
  );
});

test("list reconciliation removes explicitly excluded contacts already on a list", () => {
  assert.deepEqual(
    managedContactRows(
      [
        {
          contact_id: "excluded-id",
          email_address: { address: "Excluded@Example.com" },
        },
        {
          contact_id: "unrelated-id",
          email_address: { address: "unrelated@example.com" },
        },
      ],
      new Set(),
      new Map(),
      "delivery",
      new Set(["excluded@example.com"]),
    ),
    [
      {
        email: "excluded@example.com",
        contactId: "excluded-id",
        seenDeliveryId: "delivery",
        desiredDeliveryId: null,
      },
    ],
  );
});

function mockMethod(t: any, target: any, name: string, fn: any) {
  const original = target[name];
  target[name] = fn;
  t.after(() => {
    target[name] = original;
  });
}
