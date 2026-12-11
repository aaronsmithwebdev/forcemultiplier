import assert from "node:assert/strict";
import test from "node:test";
import { publicError } from "../lib/errors";
import { db } from "../lib/db";
import {
  applyBulkPreference,
  oneClickUnsubscribeUrl,
  preferenceEmail,
  preferenceUrl,
  previewBulkPreference,
  unsubscribeAll,
} from "../lib/preferences";
import {
  buildMailgunRecipientVariables,
  prepareBroadcastHtml,
} from "../lib/campaign-sends";

test("marketing variables include personalised, tamper-resistant preference and one-click links", () => {
  const original = process.env.APP_ENCRYPTION_KEY;
  process.env.APP_ENCRYPTION_KEY = "a".repeat(64);
  try {
    const url = new URL(preferenceUrl("person@example.org"));
    assert.equal(url.pathname, "/manage-email-preferences");
    assert.equal(
      preferenceEmail(url.searchParams.get("token")!),
      "person@example.org",
    );
    const oneClick = new URL(
      oneClickUnsubscribeUrl("person@example.org", "send_1"),
    );
    assert.equal(oneClick.pathname, "/api/email-preferences/one-click");
    assert.equal(oneClick.searchParams.get("s"), "send_1");
    assert.equal(
      preferenceEmail(oneClick.searchParams.get("token")!),
      "person@example.org",
    );
    assert.throws(
      () => preferenceEmail(`${url.searchParams.get("token")}x`),
      /Invalid preference link/,
    );
    const vars = buildMailgunRecipientVariables(
      { email: "person@example.org", name: null },
      [],
      "send_1",
      false,
    );
    assert.match(vars.preference_url, /manage-email-preferences/);
    assert.match(
      vars.one_click_unsubscribe_url,
      /api\/email-preferences\/one-click/,
    );
    assert.match(
      prepareBroadcastHtml("<body>Hi</body>"),
      /%recipient\.preference_url%/,
    );
  } finally {
    if (original === undefined) delete process.env.APP_ENCRYPTION_KEY;
    else process.env.APP_ENCRYPTION_KEY = original;
  }
});

test("subscriber unsubscribe records a durable global block and audit trail", async (t) => {
  const transaction = db.$transaction;
  const categories = db.preferenceCategory.findMany;
  const choices = db.categoryPreference.findMany;
  const suppression = db.suppression.findUnique;
  const person = db.person.findFirst;
  const event = db.preferenceEvent.findFirst;
  const writes: string[] = [];
  db.$transaction = (async (callback: (tx: unknown) => Promise<void>) =>
    callback({
      suppression: {
        findUnique: async () => null,
        create: async () => {
          writes.push("suppression");
        },
        update: async () => {
          writes.push("suppression");
        },
      },
      suppressionEvent: {
        create: async () => {
          writes.push("suppression event");
        },
      },
      preferenceEvent: {
        create: async () => {
          writes.push("preference event");
        },
      },
    })) as typeof transaction;
  db.preferenceCategory.findMany =
    (async () => []) as unknown as typeof categories;
  db.categoryPreference.findMany =
    (async () => []) as unknown as typeof choices;
  db.suppression.findUnique = (async () => ({
    kind: "global_unsubscribe",
  })) as unknown as typeof suppression;
  db.person.findFirst = (async () => null) as unknown as typeof person;
  db.preferenceEvent.findFirst = (async () => null) as unknown as typeof event;
  t.after(() => {
    db.$transaction = transaction;
    db.preferenceCategory.findMany = categories;
    db.categoryPreference.findMany = choices;
    db.suppression.findUnique = suppression;
    db.person.findFirst = person;
    db.preferenceEvent.findFirst = event;
  });
  const result = await unsubscribeAll("person@example.org");
  assert.deepEqual(writes, [
    "suppression",
    "suppression event",
    "preference event",
  ]);
  assert.equal(result.globallyUnsubscribed, true);
});

test("bulk opt-ins skip global suppressions and existing choices; opt-outs update recorded opt-ins", async (t) => {
  const count = db.preferenceCategory.count;
  const audience = db.audience.findUnique;
  const query = db.$queryRaw;
  const statements: string[] = [];
  db.preferenceCategory.count = (async () => 1) as typeof count;
  db.audience.findUnique = (async () => ({
    runs: [{ id: "run-1" }],
  })) as unknown as typeof audience;
  db.$queryRaw = (async (sql: { sql: string }) => {
    statements.push(sql.sql);
    return [{ count: 2n }];
  }) as typeof query;
  t.after(() => {
    db.preferenceCategory.count = count;
    db.audience.findUnique = audience;
    db.$queryRaw = query;
  });

  assert.deepEqual(await previewBulkPreference("aud-1", "cat-1", true), {
    count: 2,
    runId: "run-1",
  });
  assert.match(statements[0], /"Suppression"/);
  assert.match(statements[0], /"CategoryPreference"/);
  assert.deepEqual(
    await applyBulkPreference("aud-1", "cat-1", true, "run-1", "staff-1"),
    { changed: 2 },
  );
  assert.match(statements[1], /ON CONFLICT \(email, "categoryId"\) DO NOTHING/);
  assert.deepEqual(
    await applyBulkPreference("aud-1", "cat-1", false, "run-1", "staff-1"),
    { changed: 2 },
  );
  assert.match(statements[2], /DO UPDATE SET "optedIn"=FALSE/);
  await assert.rejects(
    applyBulkPreference("aud-1", "cat-1", true, "old-run", "staff-1"),
    /Preview the update again/,
  );
});

test("database pool exhaustion is distinguishable from network failures", () => {
  assert.deepEqual(publicError({ code: "P2024" }), {
    error: "The app timed out waiting for a free database connection. (P2024)",
    status: 503,
  });
  assert.match(
    publicError({ cause: { code: "ECONNRESET" } }).error,
    /reset.*ECONNRESET/,
  );
});
