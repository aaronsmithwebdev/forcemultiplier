import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { db } from "../lib/db";
import {
  importSuppressions,
  reconcileSalesforceOptIns,
  salesforceMatches,
  salesforceOptInQuery,
  salesforceOptOutQuery,
  salesforceOptOutRows,
  shouldClearSalesforceSuppression,
  runSalesforceSuppressionSync,
} from "../lib/suppressions";
import { receiveMailgunWebhook } from "../lib/mailgun-webhooks";
import { encrypt } from "../lib/security";

function mockMethod(t: any, target: any, name: string, fn: any) {
  const original = target[name];
  target[name] = fn;
  t.after(() => {
    target[name] = original;
  });
}

test("suppression imports normalize, deduplicate and preserve existing rows", async (t) => {
  mockMethod(t, db.suppression, "updateMany", async ({ where, data }: any) => {
    assert.deepEqual(where.email.in, ["one@example.com", "two@example.com"]);
    assert.deepEqual(data, { revision: { increment: 1 } });
    return { count: 2 };
  });
  mockMethod(t, db.suppression, "createMany", async ({ data }: any) => {
    assert.deepEqual(
      data.map((row: any) => row.email),
      ["one@example.com", "two@example.com"],
    );
    return { count: 1 };
  });
  mockMethod(t, db.suppressionEvent, "createMany", async ({ data }: any) => {
    assert.equal(data.length, 2);
    assert.ok(
      data.every((row: any) => row.direction === "import_to_forcemultiplier"),
    );
    return { count: 2 };
  });
  let confirmationCleared = false;
  mockMethod(
    t,
    db.salesforceSuppressionSync,
    "updateMany",
    async ({ data }: any) => {
      assert.deepEqual(data, {
        baselineConfirmedAt: null,
        baselineConfirmedBy: null,
      });
      confirmationCleared = true;
      return { count: 1 };
    },
  );
  mockMethod(t, db, "$transaction", async (operations: any[]) =>
    Promise.all(operations),
  );
  assert.deepEqual(
    await importSuppressions(
      [" ONE@example.com ", "one@example.com", "two@example.com"],
      "legacy.csv",
      "user-1",
    ),
    { submitted: 2, added: 1, existing: 1 },
  );
  assert.equal(confirmationCleared, true);
});

test("signed Mailgun unsubscribe, complaint, and hard bounce webhooks are immediate and idempotent", async (t) => {
  const now = Date.parse("2026-09-27T04:00:00.000Z");
  const signingKey = "mailgun-test-signing-key-123456";
  function makeSigned(eventData: Record<string, unknown>, token = "tok_1") {
    const timestamp = String(Math.floor(now / 1000));
    const sig = createHmac("sha256", signingKey)
      .update(`${timestamp}${token}`)
      .digest("hex");
    return JSON.stringify({
      signature: { timestamp, token, signature: sig },
      "event-data": eventData,
    });
  }
  const payload = makeSigned({
    id: "ev_unsub_1",
    event: "unsubscribed",
    timestamp: now / 1000 - 1,
    recipient: " Person@Example.org ",
  });

  let createdSuppression: any;
  let event: any;
  mockMethod(t, db.suppression, "createMany", async (args: any) => {
    createdSuppression = args.data[0];
    return { count: 1 };
  });
  mockMethod(t, db.suppression, "updateMany", async () => ({ count: 0 }));
  mockMethod(t, db.suppressionEvent, "createMany", async (args: any) => {
    event = args;
    return { count: 1 };
  });
  mockMethod(t, db, "$transaction", async (operation: any) => operation(db));

  assert.deepEqual(await receiveMailgunWebhook(payload, signingKey, now), {
    received: true,
    suppressed: true,
    type: "unsubscribed",
  });
  assert.equal(createdSuppression.email, "person@example.org");
  assert.equal(createdSuppression.kind, "global_unsubscribe");
  assert.equal(event.data[0].dedupeKey, "mailgun:unsub:ev_unsub_1");
  assert.equal(event.data[0].direction, "mailgun_to_forcemultiplier");
  assert.equal(event.skipDuplicates, true);

  // Permanent hard bounce creates a hard_bounce delivery block
  const bouncePayload = makeSigned(
    {
      id: "ev_bounce_1",
      event: "failed",
      severity: "permanent",
      reason: "bounce",
      timestamp: now / 1000,
      recipient: "bounced@example.org",
      "delivery-status": { message: "550 5.1.1 User unknown" },
    },
    "tok_2",
  );
  assert.deepEqual(
    await receiveMailgunWebhook(bouncePayload, signingKey, now),
    {
      received: true,
      matched: false,
      suppressed: true,
      type: "failed",
    },
  );
  assert.equal(createdSuppression.email, "bounced@example.org");
  assert.equal(createdSuppression.kind, "hard_bounce");

  // Duplicate webhook is ignored cleanly
  mockMethod(t, db.suppressionEvent, "createMany", async () => ({ count: 0 }));
  mockMethod(t, db.suppression, "createMany", async () => {
    throw new Error("Duplicate webhook must not suppress again");
  });
  assert.deepEqual(await receiveMailgunWebhook(payload, signingKey, now), {
    received: true,
    suppressed: false,
    type: "unsubscribed",
  });

  // Tampered signature or stale timestamp is rejected
  await assert.rejects(
    receiveMailgunWebhook(
      payload.replace("tok_1", "tok_tampered"),
      signingKey,
      now,
    ),
    /Invalid Mailgun webhook/,
  );
  await assert.rejects(
    receiveMailgunWebhook(payload, signingKey, now + 301_000),
    /Invalid Mailgun webhook/,
  );
});

test("Salesforce opt-out scans use a bounded watermark", () => {
  const cursor = new Date("2026-09-24T00:00:00.000Z");
  const boundary = new Date("2026-09-25T00:00:00.000Z");
  const query = salesforceOptOutQuery(cursor, boundary);
  assert.match(query, /HasOptedOutOfEmail = true/);
  assert.match(query, /SystemModstamp > 2026-09-24T00:00:00.000Z/);
  assert.match(query, /SystemModstamp <= 2026-09-25T00:00:00.000Z/);
  assert.match(query, /ORDER BY SystemModstamp, Id$/);
});

test("Salesforce email matching retains every Contact sharing an address", () => {
  const matches = salesforceMatches([
    {
      Id: "003000000000000001",
      Email: " ONE@example.com ",
      HasOptedOutOfEmail: false,
    },
    {
      Id: "003000000000000002",
      Email: "one@example.com",
      HasOptedOutOfEmail: true,
    },
    {
      Id: "003000000000000003",
      Email: "two@example.com",
      HasOptedOutOfEmail: false,
    },
  ]);
  assert.equal(matches.get("one@example.com")?.length, 2);
  assert.equal(matches.get("two@example.com")?.length, 1);
});

test("opt-out sync resolves shared emails when any Contact is opted out, including old ambiguous results", async (t) => {
  const key = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  t.after(() => {
    if (key === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = key;
  });
  const events: any[] = [
    "queued",
    "ambiguous",
    "ambiguous",
    "queued",
    "queued",
  ].map((status, index) => ({
    id: `event-${index}`,
    email: `person${index}@example.org`,
    status,
    error: status === "ambiguous" ? "Multiple Contacts" : null,
    salesforceId: null,
    processedAt: null,
    attempts: 0,
  }));
  const records = [
    [false, true],
    [true, false],
    [false, false],
    [],
    [false],
  ].flatMap((flags, index) =>
    flags.map((HasOptedOutOfEmail, duplicate) => ({
      Id: `0030000000000000${index}${duplicate}`,
      Email: events[index].email,
      HasOptedOutOfEmail,
    })),
  );
  const sync = { enabled: true, orgId: "org-1", leaseUntil: null };
  mockMethod(t, db.connection, "findUnique", async () => ({
    externalId: sync.orgId,
    instanceUrl: "https://org.my.salesforce.com",
    tokens: encrypt(
      JSON.stringify({ accessToken: "test", refreshToken: "test" }),
    ),
    expiresAt: new Date(Date.now() + 3600000),
  }));
  mockMethod(
    t,
    db.salesforceSuppressionSync,
    "findUniqueOrThrow",
    async () => sync,
  );
  mockMethod(t, db.salesforceSuppressionSync, "findUnique", async () => sync);
  mockMethod(
    t,
    db.salesforceSuppressionSync,
    "updateMany",
    async ({ data }: any) => {
      Object.assign(sync, data);
      return { count: 1 };
    },
  );
  mockMethod(t, db.salesforceSuppressionSync, "update", async () => sync);
  mockMethod(t, db.suppression, "createMany", async () => ({ count: 0 }));
  mockMethod(t, db.suppression, "updateMany", async () => ({ count: 0 }));
  mockMethod(t, db.suppressionEvent, "createMany", async () => ({ count: 0 }));
  mockMethod(t, db.suppressionEvent, "findMany", async ({ where }: any) =>
    events.filter((event) => where.status.in.includes(event.status)),
  );
  mockMethod(t, db.suppressionEvent, "update", async ({ where, data }: any) => {
    const event = events.find((event) => event.id === where.id)!;
    Object.assign(event, data);
    return event;
  });
  mockMethod(t, db, "$queryRaw", async () => []);
  mockMethod(t, db, "$transaction", async (operations: any[]) =>
    Promise.all(operations),
  );
  const writes: any[] = [];
  mockMethod(t, globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (init.method === "PATCH") {
      const body = JSON.parse(String(init.body));
      writes.push(...body.records);
      return Response.json(body.records.map(() => ({ success: true })));
    }
    const query = new URL(url).searchParams.get("q")!;
    return Response.json({
      done: true,
      records: query.includes("WHERE Email IN") ? records : [],
    });
  });

  assert.deepEqual(await runSalesforceSuppressionSync(), { ran: true });
  assert.deepEqual(
    events.map((event) => event.status),
    [
      "already_opted_out",
      "already_opted_out",
      "ambiguous",
      "unmatched",
      "written",
    ],
  );
  for (const event of events.slice(0, 2)) {
    assert.equal(event.error, null);
    assert.equal(
      event.salesforceId,
      records.find(
        (record) => record.Email === event.email && record.HasOptedOutOfEmail,
      )!.Id,
    );
    assert.ok(event.processedAt instanceof Date);
  }
  assert.deepEqual(writes, [
    {
      attributes: { type: "Contact" },
      Id: records.at(-1)!.Id,
      HasOptedOutOfEmail: true,
    },
  ]);
});

test("Salesforce opt-outs retain observed time and direction", () => {
  const recordedAt = new Date("2026-09-25T01:00:00.000Z");
  const rows = salesforceOptOutRows(
    [
      {
        Id: "003000000000000001",
        Email: "Person@Example.org",
        HasOptedOutOfEmail: true,
        SystemModstamp: "2026-09-24T23:59:00.000Z",
      },
      {
        Id: "003000000000000002",
        Email: null,
        HasOptedOutOfEmail: true,
        SystemModstamp: "2026-09-24T23:58:00.000Z",
      },
    ],
    "org-1",
    recordedAt,
  );
  assert.equal(rows.suppressions[0].email, "person@example.org");
  assert.equal(rows.events[0].direction, "salesforce_to_forcemultiplier");
  assert.deepEqual(
    rows.events[0].occurredAt,
    new Date("2026-09-24T23:59:00.000Z"),
  );
  assert.equal(rows.events[1].status, "invalid_email");
});

test("Salesforce observes a second opt-out for the same contact as a new audit event", () => {
  const record = {
    Id: "003000000000000001",
    Email: "person@example.org",
    HasOptedOutOfEmail: true,
    SystemModstamp: "2026-10-01T00:00:00Z",
  };
  const first = salesforceOptOutRows([record], "org-1", new Date()).events[0];
  assert.equal(
    salesforceOptOutRows([record], "org-1", new Date()).events[0].dedupeKey,
    first.dedupeKey,
  );
  const second = salesforceOptOutRows(
    [{ ...record, SystemModstamp: "2026-10-02T00:00:00Z" }],
    "org-1",
    new Date(),
  ).events[0];
  assert.notEqual(second.dedupeKey, first.dedupeKey);
});

test("expired Salesforce query locator recovers from latest recorded SystemModstamp and finishes scanning", async (t) => {
  const key = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  t.after(() => {
    if (key === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = key;
  });

  const boundary = new Date("2026-12-02T05:53:59.314Z");
  const sync: any = {
    id: "salesforce",
    enabled: true,
    orgId: "org-1",
    cursor: null,
    scanCursor: "/services/data/v66.0/query/0r8expired-113400",
    scanUntil: boundary,
    leaseUntil: null,
    lastCompletedAt: null,
    error: null,
  };
  mockMethod(t, db.connection, "findUnique", async () => ({
    externalId: "org-1",
    instanceUrl: "https://org.my.salesforce.com",
    tokens: encrypt(
      JSON.stringify({ accessToken: "test", refreshToken: "test" }),
    ),
    expiresAt: new Date(Date.now() + 3600000),
  }));
  mockMethod(
    t,
    db.salesforceSuppressionSync,
    "findUniqueOrThrow",
    async () => ({ ...sync }),
  );
  mockMethod(t, db.salesforceSuppressionSync, "findUnique", async () => ({
    ...sync,
  }));
  mockMethod(
    t,
    db.salesforceSuppressionSync,
    "updateMany",
    async ({ data }: any) => {
      Object.assign(sync, data);
      return { count: 1 };
    },
  );
  mockMethod(
    t,
    db.salesforceSuppressionSync,
    "update",
    async ({ data }: any) => {
      Object.assign(sync, data);
      return sync;
    },
  );
  mockMethod(t, db.suppression, "createMany", async () => ({ count: 1 }));
  mockMethod(t, db.suppression, "updateMany", async () => ({ count: 1 }));
  mockMethod(t, db.suppressionEvent, "createMany", async () => ({ count: 1 }));
  mockMethod(t, db.suppressionEvent, "findFirst", async () => ({
    occurredAt: new Date("2026-12-01T10:00:00.000Z"),
  }));
  mockMethod(t, db.suppressionEvent, "findMany", async () => []);
  mockMethod(t, db, "$queryRaw", async () => []);
  mockMethod(t, db, "$transaction", async (operations: any[]) =>
    Promise.all(operations),
  );

  const queries: string[] = [];
  mockMethod(t, globalThis, "fetch", async (url: string) => {
    queries.push(url);
    if (url.includes("0r8expired-113400")) {
      return Response.json(
        [
          {
            errorCode: "INVALID_QUERY_LOCATOR",
            message: "invalid query locator",
          },
        ],
        { status: 400 },
      );
    }
    return Response.json({
      done: true,
      records: [
        {
          Id: "003000000000000099",
          Email: "final@example.org",
          HasOptedOutOfEmail: true,
          SystemModstamp: "2026-12-02T05:00:00.000Z",
        },
      ],
    });
  });

  assert.deepEqual(await runSalesforceSuppressionSync(), { ran: true });
  assert.equal(queries.length, 2);
  assert.match(
    queries[1]!,
    /SystemModstamp%20%3E%202026-12-01T09%3A59%3A59\.000Z/,
  );
  assert.equal(sync.scanCursor, null);
  assert.deepEqual(sync.cursor, boundary);
  assert.ok(sync.lastCompletedAt instanceof Date);
});

test("shouldClearSalesforceSuppression enforces Salesforce, duplicate, delivery-block, and outbound-race guards", () => {
  const base = {
    email: "aaron@webroi.com.au",
    revision: 1,
    kind: "global_unsubscribe",
    source: "salesforce",
    sourceRef: "0032t000002ehiVAAQ",
    occurredAt: new Date("2026-12-01T01:05:53.000Z"),
    createdAt: new Date("2026-12-02T06:45:51.000Z"),
    writtenAt: null,
    pendingOutbound: false,
    latestExternalOptOutAt: null,
  };

  // Salesforce-sourced opt-out clears once all live Contacts are opted in.
  const cleared = shouldClearSalesforceSuppression(base, [
    {
      Id: "0032t000002ehiVAAQ",
      Email: "aaron@webroi.com.au",
      HasOptedOutOfEmail: false,
      SystemModstamp: "2026-12-11T06:48:56.000Z",
    },
    {
      Id: "0039q0000023Ib8AAE",
      Email: "aaron@webroi.com.au",
      HasOptedOutOfEmail: false,
      SystemModstamp: "2026-12-11T06:51:27.000Z",
    },
  ]);
  assert.equal(cleared.clear, true);
  if (cleared.clear) {
    assert.equal(cleared.latestContactId, "0039q0000023Ib8AAE");
    assert.deepEqual(cleared.maxModstamp, new Date("2026-12-11T06:51:27.000Z"));
  }

  // Never clear when any live duplicate Contact is still opted out.
  assert.equal(
    shouldClearSalesforceSuppression(base, [
      {
        Id: "0032t000002ehiVAAQ",
        Email: "aaron@webroi.com.au",
        HasOptedOutOfEmail: false,
        SystemModstamp: "2026-12-11T06:48:56.000Z",
      },
      {
        Id: "0039q0000023Ib8AAE",
        Email: "aaron@webroi.com.au",
        HasOptedOutOfEmail: true,
        SystemModstamp: "2026-12-04T16:43:42.000Z",
      },
    ]).clear,
    false,
  );

  // Never clear hard bounces or spam complaints.
  assert.equal(
    shouldClearSalesforceSuppression({ ...base, kind: "hard_bounce" }, [
      {
        Id: "0032t000002ehiVAAQ",
        Email: "aaron@webroi.com.au",
        HasOptedOutOfEmail: false,
        SystemModstamp: "2026-12-11T06:48:56.000Z",
      },
    ]).clear,
    false,
  );
  assert.equal(
    shouldClearSalesforceSuppression({ ...base, kind: "complaint" }, [
      {
        Id: "0032t000002ehiVAAQ",
        Email: "aaron@webroi.com.au",
        HasOptedOutOfEmail: false,
        SystemModstamp: "2026-12-11T06:48:56.000Z",
      },
    ]).clear,
    false,
  );

  // Non-Salesforce unsubscribe cannot clear before outbound writeback finishes (race guard).
  assert.equal(
    shouldClearSalesforceSuppression(
      {
        ...base,
        source: "one_click_unsubscribe",
        writtenAt: null,
        pendingOutbound: true,
        latestExternalOptOutAt: new Date("2026-12-10T10:00:00.000Z"),
      },
      [
        {
          Id: "0032t000002ehiVAAQ",
          Email: "aaron@webroi.com.au",
          HasOptedOutOfEmail: false,
          SystemModstamp: "2026-12-10T10:00:30.000Z",
        },
      ],
    ).clear,
    false,
  );

  // Non-Salesforce unsubscribe CAN clear after outbound writeback completed and SF was later updated.
  assert.equal(
    shouldClearSalesforceSuppression(
      {
        ...base,
        source: "one_click_unsubscribe",
        writtenAt: new Date("2026-12-10T10:01:00.000Z"),
        pendingOutbound: false,
        latestExternalOptOutAt: new Date("2026-12-10T10:00:00.000Z"),
      },
      [
        {
          Id: "0032t000002ehiVAAQ",
          Email: "aaron@webroi.com.au",
          HasOptedOutOfEmail: false,
          SystemModstamp: "2026-12-11T06:48:56.000Z",
        },
      ],
    ).clear,
    true,
  );
});

test("incremental opt-out sync detects Salesforce re-opt-ins and clears stale Salesforce suppressions", async (t) => {
  const key = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  t.after(() => {
    if (key === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = key;
  });

  const previousCursor = new Date("2026-12-11T06:00:00.000Z");
  const sync: any = {
    id: "salesforce",
    enabled: true,
    orgId: "org-1",
    cursor: previousCursor,
    scanCursor: null,
    scanUntil: null,
    leaseUntil: null,
    lastCompletedAt: previousCursor,
    error: null,
  };
  mockMethod(t, db.connection, "findUnique", async () => ({
    externalId: "org-1",
    instanceUrl: "https://org.my.salesforce.com",
    tokens: encrypt(
      JSON.stringify({ accessToken: "test", refreshToken: "test" }),
    ),
    expiresAt: new Date(Date.now() + 3600000),
  }));
  mockMethod(
    t,
    db.salesforceSuppressionSync,
    "findUniqueOrThrow",
    async () => ({ ...sync }),
  );
  mockMethod(t, db.salesforceSuppressionSync, "findUnique", async () => ({
    ...sync,
  }));
  mockMethod(
    t,
    db.salesforceSuppressionSync,
    "updateMany",
    async ({ data }: any) => {
      Object.assign(sync, data);
      return { count: 1 };
    },
  );
  mockMethod(
    t,
    db.salesforceSuppressionSync,
    "update",
    async ({ data }: any) => {
      Object.assign(sync, data);
      return sync;
    },
  );
  const deletedSuppressions: any[] = [];
  const auditEvents: any[] = [];
  const personUpdates: any[] = [];
  mockMethod(t, db.suppression, "createMany", async () => ({ count: 0 }));
  mockMethod(t, db.suppression, "updateMany", async () => ({ count: 0 }));
  mockMethod(t, db.suppression, "deleteMany", async ({ where }: any) => {
    deletedSuppressions.push(where);
    return { count: 1 };
  });
  mockMethod(t, db.suppressionEvent, "createMany", async ({ data }: any) => {
    auditEvents.push(...data);
    return { count: data.length };
  });
  mockMethod(t, db.suppressionEvent, "updateMany", async () => ({ count: 0 }));
  mockMethod(t, db.suppressionEvent, "findMany", async () => []);
  mockMethod(t, db, "$executeRaw", async (sql: any) => {
    personUpdates.push(sql);
    return 1;
  });
  mockMethod(t, db, "$queryRaw", async (sql: any) => {
    const text = sql.strings.join("");
    if (text.includes('AS "latestExternalOptOutAt"'))
      return [
        {
          email: "aaron@webroi.com.au",
          revision: 1,
          kind: "global_unsubscribe",
          source: "salesforce",
          sourceRef: "0032t000002ehiVAAQ",
          occurredAt: new Date("2026-12-01T01:05:53.000Z"),
          createdAt: new Date("2026-12-02T06:45:51.000Z"),
          writtenAt: null,
          pendingOutbound: false,
          latestExternalOptOutAt: null,
        },
      ];
    return [];
  });
  mockMethod(t, db, "$transaction", async (operation: any) =>
    typeof operation === "function" ? operation(db) : Promise.all(operation),
  );
  mockMethod(t, globalThis, "fetch", async (url: string) => {
    const query = new URL(url).searchParams.get("q") || "";
    if (query.includes("HasOptedOutOfEmail = false"))
      return Response.json({
        done: true,
        records: [
          {
            Id: "0032t000002ehiVAAQ",
            Email: "aaron@webroi.com.au",
            HasOptedOutOfEmail: false,
            SystemModstamp: "2026-12-11T06:48:56.000Z",
          },
        ],
      });
    if (query.includes("WHERE Email IN"))
      return Response.json({
        done: true,
        records: [
          {
            Id: "0032t000002ehiVAAQ",
            Email: "aaron@webroi.com.au",
            HasOptedOutOfEmail: false,
            SystemModstamp: "2026-12-11T06:48:56.000Z",
          },
        ],
      });
    return Response.json({ done: true, records: [] });
  });

  assert.match(
    salesforceOptInQuery(previousCursor, new Date("2026-12-11T07:00:00.000Z")),
    /HasOptedOutOfEmail = false/,
  );
  assert.deepEqual(await runSalesforceSuppressionSync(), { ran: true });
  assert.equal(personUpdates.length, 1);
  assert.deepEqual(deletedSuppressions, [
    {
      email: "aaron@webroi.com.au",
      revision: 1,
      kind: { in: ["global_unsubscribe", "marketing_unsubscribe"] },
    },
  ]);
  assert.equal(auditEvents.length, 1);
  assert.equal(auditEvents[0].direction, "salesforce_resubscribe");
  assert.equal(auditEvents[0].status, "cleared");
  assert.equal(auditEvents[0].email, "aaron@webroi.com.au");
  assert.deepEqual(await reconcileSalesforceOptIns([], "org-1"), {
    cleared: 0,
  });
});
