import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { db } from "../lib/db";
import {
  importSuppressions,
  salesforceMatches,
  salesforceOptOutQuery,
  salesforceOptOutRows,
  runSalesforceSuppressionSync,
} from "../lib/suppressions";
import { receiveResendWebhook } from "../lib/resend-webhooks";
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

test("signed Resend unsubscribe webhooks are immediate and idempotent", async (t) => {
  const now = Date.parse("2026-09-27T04:00:00.000Z");
  const key = Buffer.from("a secure webhook test key");
  const secret = `whsec_${key.toString("base64")}`;
  const payload = JSON.stringify({
    type: "contact.updated",
    data: {
      id: "contact-1",
      email: " Person@Example.org ",
      updated_at: "2026-09-27T03:59:59.000Z",
      unsubscribed: true,
    },
  });
  const id = "msg_1";
  const timestamp = String(now / 1000);
  const signature = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${payload}`)
    .digest("base64");
  const headers = new Headers({
    "svix-id": id,
    "svix-timestamp": timestamp,
    "svix-signature": `v1,${signature}`,
  });
  let suppression: any;
  let event: any;
  mockMethod(t, db.suppression, "upsert", async (args: any) => {
    suppression = args;
    return args.create;
  });
  mockMethod(t, db.suppressionEvent, "createMany", async (args: any) => {
    event = args;
    return { count: 1 };
  });
  mockMethod(t, db, "$transaction", async (operation: any) => operation(db));

  assert.deepEqual(await receiveResendWebhook(payload, headers, secret, now), {
    received: true,
    suppressed: true,
  });
  assert.equal(suppression.create.email, "person@example.org");
  assert.deepEqual(suppression.update, { revision: { increment: 1 } });
  assert.equal(event.data[0].dedupeKey, "resend:msg_1");
  assert.equal(event.data[0].direction, "resend_to_forcemultiplier");
  assert.equal(event.skipDuplicates, true);
  mockMethod(t, db.suppressionEvent, "createMany", async () => ({ count: 0 }));
  mockMethod(t, db.suppression, "upsert", async () => {
    throw new Error("Duplicate webhook must not suppress again");
  });
  assert.deepEqual(await receiveResendWebhook(payload, headers, secret, now), {
    received: true,
    suppressed: false,
  });
  await assert.rejects(
    receiveResendWebhook(`${payload} `, headers, secret, now),
    /Invalid Resend webhook/,
  );
  await assert.rejects(
    receiveResendWebhook(payload, headers, secret, now + 301_000),
    /Invalid Resend webhook/,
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
