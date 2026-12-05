import assert from "node:assert/strict";
import test from "node:test";
import { db } from "../lib/db";
import {
  resendRetentionCutoff,
  runResendContactCleanup,
  saveWorkspaceSettings,
} from "../lib/resend-retention";

function mockMethod(t: any, target: any, name: string, fn: any) {
  const original = target[name];
  target[name] = fn;
  t.after(() => {
    target[name] = original;
  });
}

test("Resend retention uses exact calendar-day milliseconds", () => {
  assert.equal(
    resendRetentionCutoff(
      90,
      new Date("2026-09-27T03:00:00.000Z"),
    ).toISOString(),
    "2026-06-29T03:00:00.000Z",
  );
});

test("workspace settings persist the audience freshness limit", async (t) => {
  const settings: any = {
    businessName: null,
    logoUrl: null,
    timeZone: "Australia/Sydney",
    audienceFreshnessDays: 3,
    resendContactRetentionDays: 90,
    resendCleanupLastDeleted: 0,
  };
  mockMethod(t, db.workspaceSettings, "upsert", async () => settings);
  mockMethod(t, db.workspaceSettings, "update", async ({ data }: any) =>
    Object.assign(settings, data),
  );
  const saved = await saveWorkspaceSettings(90, "Australia/Sydney", 7);
  assert.equal(saved.audienceFreshnessDays, 7);
});

test("cleanup preserves an unsubscribe before deleting the Resend contact", async (t) => {
  const now = new Date("2026-09-27T03:00:00.000Z");
  mockMethod(t, Date, "now", () => now.getTime());
  mockMethod(t, db.workspaceSettings, "findUnique", async () => ({
    resendCleanupLeaseUntil: new Date(now.getTime() + 90000),
  }));
  const deleted: string[] = [];
  let suppression: any;
  let event: any;
  let tombstoned: any;

  mockMethod(t, db.workspaceSettings, "upsert", async () => ({
    resendContactRetentionDays: 90,
  }));
  mockMethod(t, db.workspaceSettings, "updateMany", async () => ({
    count: 1,
  }));
  mockMethod(t, db, "$queryRaw", async () => [
    {
      email: "person@example.org",
      lastActivityAt: new Date("2026-01-01T00:00:00.000Z"),
    },
  ]);
  mockMethod(t, db.suppression, "upsert", async (args: any) => {
    suppression = args;
    return args.create;
  });
  mockMethod(t, db.suppressionEvent, "createMany", async (args: any) => {
    event = args.data[0];
    return { count: 1 };
  });
  mockMethod(t, db, "$transaction", async (operations: any[]) =>
    Promise.all(operations),
  );
  mockMethod(t, db.campaignRecipient, "updateMany", async (args: any) => {
    tombstoned = args;
    return { count: 1 };
  });

  const result = await runResendContactCleanup(now, {
    get: async (email) => ({ id: "contact-1", email, unsubscribed: true }),
    delete: async (email) => {
      deleted.push(email);
    },
  });

  assert.deepEqual(result, { deleted: 1, remaining: false });
  assert.equal(suppression.create.email, "person@example.org");
  assert.equal(suppression.create.source, "resend");
  assert.equal(event.direction, "resend_to_forcemultiplier");
  assert.deepEqual(deleted, ["person@example.org"]);
  assert.deepEqual(tombstoned.data.providerContactDeletedAt, now);
});

test("cleanup that loses its lease cannot delete a contact during consent reconciliation", async (t) => {
  const now = new Date();
  let owner = new Date(now.getTime() + 90000);
  let deleted = false;
  mockMethod(t, db.workspaceSettings, "upsert", async () => ({
    resendContactRetentionDays: 90,
  }));
  mockMethod(t, db.workspaceSettings, "updateMany", async () => ({ count: 1 }));
  mockMethod(t, db.workspaceSettings, "findUnique", async () => ({
    resendCleanupLeaseUntil: owner,
  }));
  mockMethod(t, db, "$queryRaw", async () => [
    { email: "person@example.org", lastActivityAt: new Date(0) },
  ]);
  const result = await runResendContactCleanup(now, {
    get: async (email) => {
      owner = new Date(now.getTime() + 300000);
      return { id: "contact-1", email, unsubscribed: false };
    },
    delete: async () => {
      deleted = true;
    },
  });
  assert.equal(deleted, false);
  assert.deepEqual(result, { deleted: 0, remaining: true });
});
