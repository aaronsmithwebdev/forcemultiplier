import assert from "node:assert/strict";
import test from "node:test";
import { db } from "../lib/db";
import {
  classifyRecipientOutcome,
  getSalesforceContactOverview,
  requireSalesforceIntegrationAuth,
  updateSalesforceContactPreferences,
  verifyBearerToken,
} from "../lib/salesforce-integration-api";

function mockMethod(t: any, target: any, name: string, fn: any) {
  const original = target[name];
  target[name] = fn;
  t.after(() => {
    target[name] = original;
  });
}

test("verifyBearerToken and org header verification enforce constant-time Bearer auth", async (t) => {
  const secret = "s".repeat(32);
  assert.throws(
    () => verifyBearerToken(`Bearer ${secret}`, "short"),
    /not configured/,
  );
  assert.throws(() => verifyBearerToken(null, secret), /Missing or invalid/);
  assert.throws(
    () => verifyBearerToken("Basic abc", secret),
    /Missing or invalid/,
  );
  assert.throws(
    () => verifyBearerToken(`Bearer ${"x".repeat(32)}`, secret),
    /Invalid/,
  );
  assert.doesNotThrow(() => verifyBearerToken(`Bearer ${secret}`, secret));

  const originalEnv = process.env.SALESFORCE_INTEGRATION_API_KEY;
  process.env.SALESFORCE_INTEGRATION_API_KEY = secret;
  t.after(() => {
    if (originalEnv === undefined)
      delete process.env.SALESFORCE_INTEGRATION_API_KEY;
    else process.env.SALESFORCE_INTEGRATION_API_KEY = originalEnv;
  });

  mockMethod(t, db.connection, "findUnique", async () => ({
    externalId: "00D000000000001AAA",
  }));

  await assert.doesNotReject(
    requireSalesforceIntegrationAuth(
      new Request(
        "https://example.org/api/integrations/salesforce/contacts/003000000000001AAA",
        {
          headers: {
            authorization: `Bearer ${secret}`,
            "x-salesforce-org-id": "00D000000000001",
          },
        },
      ),
    ),
  );

  await assert.rejects(
    requireSalesforceIntegrationAuth(
      new Request(
        "https://example.org/api/integrations/salesforce/contacts/003000000000001AAA",
        {
          headers: {
            authorization: `Bearer ${secret}`,
            "x-salesforce-org-id": "00D999999999999AAA",
          },
        },
      ),
    ),
    /does not match/,
  );
});

test("classifyRecipientOutcome prioritizes unsubscribe, complaint, bounce, click, open, Apple MPP, delivered, and sent", () => {
  const now = new Date("2026-12-05T00:00:00.000Z");
  const base = {
    deliveredAt: null as Date | null,
    bouncedAt: null as Date | null,
    complainedAt: null as Date | null,
    unsubscribedAt: null as Date | null,
    openedAt: null as Date | null,
    proxyOpenedAt: null as Date | null,
    clickedAt: null as Date | null,
  };
  assert.equal(classifyRecipientOutcome(base).outcome, "sent");
  assert.equal(
    classifyRecipientOutcome({ ...base, deliveredAt: now }).outcome,
    "delivered",
  );
  assert.equal(
    classifyRecipientOutcome({ ...base, deliveredAt: now, proxyOpenedAt: now })
      .outcome,
    "proxy_opened",
  );
  assert.equal(
    classifyRecipientOutcome({
      ...base,
      deliveredAt: now,
      proxyOpenedAt: now,
      openedAt: now,
    }).outcome,
    "opened",
  );
  assert.equal(
    classifyRecipientOutcome({ ...base, openedAt: now, clickedAt: now })
      .outcome,
    "clicked",
  );
  assert.equal(
    classifyRecipientOutcome({ ...base, clickedAt: now, bouncedAt: now })
      .outcome,
    "bounced",
  );
  assert.equal(
    classifyRecipientOutcome({ ...base, bouncedAt: now, complainedAt: now })
      .outcome,
    "complained",
  );
  assert.equal(
    classifyRecipientOutcome({
      ...base,
      complainedAt: now,
      unsubscribedAt: now,
    }).outcome,
    "unsubscribed",
  );
});

test("getSalesforceContactOverview returns sent campaigns with interactions, clicked links, preferences, and audiences", async (t) => {
  const originalUrl = process.env.APP_URL;
  process.env.APP_URL = "https://mitonews.example.org";
  t.after(() => {
    if (originalUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = originalUrl;
  });

  mockMethod(t, db.connection, "findUnique", async () => ({
    externalId: "00D000000000001AAA",
  }));
  mockMethod(t, db.person, "findFirst", async ({ where }: any) => {
    if (where.optedOut) return null;
    return {
      id: "person-1",
      orgId: "00D000000000001AAA",
      salesforceId: "003000000000001AAA",
      email: "jane@example.org",
      firstName: "Jane",
      lastName: "Doe",
      optedOut: false,
      mergedIntoId: null,
    };
  });
  mockMethod(t, db.contactMirror, "findFirst", async () => null);
  mockMethod(t, db.person, "findMany", async () => []);
  mockMethod(t, db.personEmail, "findMany", async () => [
    { email: "jane@example.org" },
  ]);
  mockMethod(t, db.preferenceCategory, "findMany", async () => [
    { id: "cat-1", title: "Mito News", description: "Monthly updates" },
    { id: "cat-2", title: "Events", description: "Walks and events" },
  ]);
  mockMethod(t, db.categoryPreference, "findMany", async () => [
    {
      email: "jane@example.org",
      categoryId: "cat-1",
      optedIn: true,
      source: "subscriber",
      updatedAt: new Date("2026-12-01T08:00:00.000Z"),
    },
  ]);
  mockMethod(t, db.suppression, "findUnique", async () => null);
  mockMethod(t, db.preferenceEvent, "findFirst", async () => null);
  mockMethod(t, db.preferenceEvent, "findMany", async () => [
    {
      id: "pe-1",
      email: "jane@example.org",
      categoryId: "cat-1",
      optedIn: true,
      source: "subscriber",
      actorId: null,
      createdAt: new Date("2026-12-01T08:00:00.000Z"),
    },
  ]);
  mockMethod(t, db.marketingResubscription, "findFirst", async () => null);

  let recipientCalls = 0;
  mockMethod(t, db.campaignRecipient, "findMany", async () => {
    recipientCalls++;
    if (recipientCalls === 1) {
      return [
        {
          deliveredAt: new Date("2026-12-05T02:00:10.000Z"),
          bouncedAt: null,
          complainedAt: null,
          unsubscribedAt: null,
          openedAt: new Date("2026-12-05T03:00:00.000Z"),
          proxyOpenedAt: null,
          clickedAt: new Date("2026-12-05T03:05:00.000Z"),
          botClickedAt: null,
        },
        {
          deliveredAt: null,
          bouncedAt: new Date("2026-11-20T01:00:00.000Z"),
          complainedAt: null,
          unsubscribedAt: null,
          openedAt: null,
          proxyOpenedAt: null,
          clickedAt: null,
          botClickedAt: null,
        },
      ];
    }
    return [
      {
        sendId: "send-1",
        email: "jane@example.org",
        status: "submitted",
        deliveredAt: new Date("2026-12-05T02:00:10.000Z"),
        bouncedAt: null,
        bounceType: null,
        bounceDetail: null,
        complainedAt: null,
        unsubscribedAt: null,
        openedAt: new Date("2026-12-05T03:00:00.000Z"),
        openSource: "pixel",
        openCount: 2,
        proxyOpenedAt: null,
        proxyOpenCount: 0,
        clickedAt: new Date("2026-12-05T03:05:00.000Z"),
        clickCount: 1,
        botClickedAt: null,
        botClickCount: 0,
        lastEventAt: new Date("2026-12-05T03:05:00.000Z"),
        send: {
          id: "send-1",
          status: "sent",
          subject: "December Highlights",
          fromName: "Mito Foundation",
          fromEmail: "news@mito.org.au",
          serviceNotice: false,
          preferenceCategoryId: "cat-1",
          createdAt: new Date("2026-12-05T01:55:00.000Z"),
          finishedAt: new Date("2026-12-05T02:00:00.000Z"),
          campaign: { id: "cmp-1", name: "December Newsletter" },
        },
      },
      {
        sendId: "send-2",
        email: "jane@example.org",
        status: "submitted",
        deliveredAt: null,
        bouncedAt: new Date("2026-11-20T01:00:00.000Z"),
        bounceType: "Permanent",
        bounceDetail: "Mailbox unavailable",
        complainedAt: null,
        unsubscribedAt: null,
        openedAt: null,
        openSource: null,
        openCount: 0,
        proxyOpenedAt: null,
        proxyOpenCount: 0,
        clickedAt: null,
        clickCount: 0,
        botClickedAt: null,
        botClickCount: 0,
        lastEventAt: new Date("2026-11-20T01:00:00.000Z"),
        send: {
          id: "send-2",
          status: "sent",
          subject: "November Event",
          fromName: "Mito Foundation",
          fromEmail: "events@mito.org.au",
          serviceNotice: true,
          preferenceCategoryId: null,
          createdAt: new Date("2026-11-20T00:55:00.000Z"),
          finishedAt: new Date("2026-11-20T00:59:00.000Z"),
          campaign: { id: "cmp-2", name: "Walk Reminder" },
        },
      },
    ];
  });
  mockMethod(t, db.campaignTrackingEvent, "findMany", async () => [
    {
      sendId: "send-1",
      email: "jane@example.org",
      occurredAt: new Date("2026-12-05T03:05:00.000Z"),
      link: { url: "https://mito.org.au/research", label: "Read more" },
    },
  ]);
  mockMethod(t, db.audienceMember, "findMany", async () => [
    {
      run: {
        id: "run-2",
        audienceId: "aud-1",
        createdAt: new Date("2026-12-04T00:00:00.000Z"),
        finishedAt: new Date("2026-12-04T00:05:00.000Z"),
        audience: { id: "aud-1", name: "NSW Supporters" },
      },
    },
  ]);
  mockMethod(t, db.pullRun, "findMany", async () => [
    { id: "run-2", audienceId: "aud-1" },
  ]);

  const overview = await getSalesforceContactOverview("003000000000001AAA");
  assert.equal(overview.contact.found, true);
  assert.equal(overview.contact.email, "jane@example.org");
  assert.equal(
    overview.contact.mitoNewsUrl,
    "https://mitonews.example.org/contacts/003000000000001AAA",
  );
  assert.equal(overview.consent.globallyUnsubscribed, false);
  assert.equal(overview.preferences.categories.length, 2);
  assert.equal(overview.preferences.categories[0].optedIn, true);
  assert.equal(overview.preferences.categories[1].recorded, false);
  assert.equal(overview.campaigns.total, 2);
  assert.equal(overview.campaigns.summary.clicked, 1);
  assert.equal(overview.campaigns.summary.bounced, 1);
  assert.equal(overview.campaigns.items[0].outcome, "clicked");
  assert.equal(overview.campaigns.items[0].engagement.clickedLinks.length, 1);
  assert.equal(
    overview.campaigns.items[0].engagement.clickedLinks[0].url,
    "https://mito.org.au/research",
  );
  assert.equal(overview.campaigns.items[1].outcome, "bounced");
  assert.equal(overview.campaigns.items[1].delivery.bounceType, "Permanent");
  assert.equal(overview.audiences.length, 1);
  assert.equal(overview.audiences[0].current, true);
});

test("updateSalesforceContactPreferences records salesforce_staff changes using fallback email when Contact is not yet mirrored", async (t) => {
  const originalUrl = process.env.APP_URL;
  process.env.APP_URL = "https://mitonews.example.org";
  t.after(() => {
    if (originalUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = originalUrl;
  });

  const savedEvents: any[] = [];
  const savedChoices = new Map<string, any>();

  mockMethod(t, db.connection, "findUnique", async () => ({
    externalId: "00D000000000001AAA",
  }));
  mockMethod(t, db.person, "findFirst", async () => null);
  mockMethod(t, db.contactMirror, "findFirst", async () => null);
  mockMethod(t, db.preferenceCategory, "count", async () => 1);
  mockMethod(t, db.preferenceCategory, "findMany", async () => [
    { id: "cat-1", title: "Mito News", description: "Monthly updates" },
  ]);
  mockMethod(
    t,
    db,
    "$transaction",
    async (callback: (tx: any) => Promise<void>) =>
      callback({
        categoryPreference: {
          findUnique: async () => null,
          upsert: async ({ create }: any) => {
            savedChoices.set(create.categoryId, {
              ...create,
              updatedAt: new Date("2026-12-10T01:00:00.000Z"),
            });
          },
        },
        preferenceEvent: {
          create: async ({ data }: any) => {
            savedEvents.push({
              id: "evt-new",
              ...data,
              createdAt: new Date("2026-12-10T01:00:00.000Z"),
            });
          },
        },
      }),
  );
  mockMethod(t, db.categoryPreference, "findMany", async () => [
    ...savedChoices.values(),
  ]);
  mockMethod(t, db.suppression, "findUnique", async () => null);
  mockMethod(t, db.preferenceEvent, "findFirst", async () => null);
  mockMethod(t, db.preferenceEvent, "findMany", async () => savedEvents);
  mockMethod(t, db.marketingResubscription, "findFirst", async () => null);

  const result = await updateSalesforceContactPreferences(
    "003000000000099AAA",
    {
      email: "New.Supporter@Example.org",
      actor: "Sarah Staff (sarah@mito.org.au)",
      choices: [{ categoryId: "cat-1", optedIn: true }],
    },
  );

  assert.equal(result.contact.email, "new.supporter@example.org");
  assert.equal(savedEvents.length, 1);
  assert.equal(savedEvents[0].source, "salesforce_staff");
  assert.equal(savedEvents[0].actorId, "Sarah Staff (sarah@mito.org.au)");
  assert.equal(result.preferences.categories[0].optedIn, true);
  assert.equal(result.preferences.categories[0].source, "salesforce_staff");
});
